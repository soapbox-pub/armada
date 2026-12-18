// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encrypt as nip44Encrypt } from 'nostr-tools/nip44';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';

import { bytesToHex, communityIdOf, editionBinding, guestbookGroupKey, hexToBytes, random32 } from '@/concord/lib/derive';
import { buildEditionRumor } from '@/concord/lib/edition';
import { KIND_JOIN_LEAVE, KIND_MESSAGE, KIND_SEAL_ENCRYPTED, KIND_SEAL_PLAINTEXT, VSK_BANLIST, VSK_GRANT, VSK_INVITE_REGISTRY, VSK_METADATA } from '@/concord/lib/kinds';
import { VSK_RANKED_ROLE } from '@/concord/lib/roster';
import { buildRumor } from '@/concord/lib/stream';
import type { NostrRumor } from '@/lib/nostrRumor';

const PORTAL = 'https://bridge.example.com';

/** platform.ts reads `window.ENV` once at load, so every case re-imports the graph. */
async function load(portalUrl = PORTAL) {
  vi.resetModules();
  window.ENV = { BRIDGE_PORTAL_URL: portalUrl };
  return await import('./bridgeApi');
}

beforeEach(() => {
  sessionStorage.clear();
});

afterEach(() => {
  delete window.ENV;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('bridgeApi', () => {
  it('refuses to call anything when no portal is configured', async () => {
    const { bridgeApi } = await load('');
    await expect(bridgeApi('/api/me')).rejects.toThrow(/no Discord bridge portal/i);
  });

  it('sends the stored token as a bearer header', async () => {
    const { bridgeApi, setBridgeToken } = await load();
    setBridgeToken('a'.repeat(48));
    const fetchMock = vi.fn(async () => new Response('{"ok":true}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await bridgeApi('/api/me');

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${PORTAL}/api/me`);
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${'a'.repeat(48)}`);
  });

  it('omits the header entirely when there is no token', async () => {
    const { bridgeApi } = await load();
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await bridgeApi('/api/me');

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it("surfaces the portal's error string, which is written for humans", async () => {
    const { bridgeApi } = await load();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"error":"you do not hold Manage Server in that guild"}', { status: 403 })),
    );

    await expect(bridgeApi('/api/imports')).rejects.toThrow(/Manage Server/);
  });

  // A dead token must not strand the wizard on a session it can't recover from.
  it('clears the token on 401', async () => {
    const { bridgeApi, setBridgeToken, bridgeToken } = await load();
    setBridgeToken('b'.repeat(48));
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"unauthorized"}', { status: 401 })));

    await expect(bridgeApi('/api/me')).rejects.toThrow();
    expect(bridgeToken()).toBeNull();
  });

  it('reports a network failure as a reachability problem, not a crash', async () => {
    const { bridgeApi } = await load();
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('failed to fetch'); }));

    await expect(bridgeApi('/api/me')).rejects.toThrow(/Couldn't reach the bridge portal/i);
  });
});

describe('connectDiscord', () => {
  function fakePopup() {
    const popup = { closed: false, close: vi.fn() };
    vi.stubGlobal('open', vi.fn(() => popup));
    return popup;
  }

  it('rejects when the popup is blocked', async () => {
    const { connectDiscord } = await load();
    vi.stubGlobal('open', vi.fn(() => null));
    await expect(connectDiscord()).rejects.toThrow(/blocked/i);
  });

  it('stores the token from a message sent by the portal origin', async () => {
    const { connectDiscord, bridgeToken } = await load();
    fakePopup();

    const promise = connectDiscord();
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: PORTAL,
        data: { type: 'armada-bridge-session', token: 'c'.repeat(48) },
      }),
    );

    await expect(promise).resolves.toBeUndefined();
    expect(bridgeToken()).toBe('c'.repeat(48));
  });

  // The whole security of the handoff rests on this check: any page can
  // postMessage at us claiming to be the portal.
  it('ignores a token from any other origin', async () => {
    const { connectDiscord, bridgeToken } = await load();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"pending":true}', { status: 200 })));
    const popup = fakePopup();

    const promise = connectDiscord({ closeGraceMs: 20, pollMs: 5 });
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: 'https://evil.example.com',
        data: { type: 'armada-bridge-session', token: 'd'.repeat(48) },
      }),
    );

    // Nothing was accepted; the attempt is still pending until the user gives up.
    expect(bridgeToken()).toBeNull();

    popup.closed = true;
    await expect(promise).rejects.toThrow(/cancelled/i);
  });

  it('rejects when the popup closes and the claim keeps coming up empty', async () => {
    const { connectDiscord } = await load();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"pending":true}', { status: 200 })));
    const popup = fakePopup();

    const promise = connectDiscord({ closeGraceMs: 20, pollMs: 5 });
    popup.closed = true;

    await expect(promise).rejects.toThrow(/cancelled/i);
  });

  // The COOP path: Discord's login severs window.opener, so no message ever
  // arrives — the token comes home through the nonce claim instead, even
  // after the callback page has already closed the popup.
  it('claims the token by nonce when the popup closes without a message', async () => {
    const { connectDiscord, bridgeToken } = await load();
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ token: 'e'.repeat(48) }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const popup = fakePopup();

    const promise = connectDiscord({ closeGraceMs: 5_000, pollMs: 5 });
    popup.closed = true;

    await expect(promise).resolves.toBeUndefined();
    expect(bridgeToken()).toBe('e'.repeat(48));

    // The claim carried the same nonce the popup URL was minted with.
    const openMock = window.open as unknown as ReturnType<typeof vi.fn>;
    const openedUrl = String(openMock.mock.calls[0][0]);
    const nonce = /[?&]nonce=([0-9a-f]{32})/.exec(openedUrl)?.[1];
    expect(nonce).toBeTruthy();
    const calls = fetchMock.mock.calls as unknown as [string, RequestInit][];
    const claimCall = calls.find(([u]) => String(u).endsWith('/api/auth/claim'));
    expect(claimCall).toBeTruthy();
    expect(JSON.parse(claimCall![1].body as string)).toEqual({ nonce });
  });

  it('confirms an import with the seals alone: the emoji packs never go to the portal', async () => {
    const { confirmImport } = await load();
    const fetchMock = vi.fn(async () => new Response('{"ok":true}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await confirmImport('imp-1', [{ id: 'x' }]);

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${PORTAL}/api/imports/imp-1/confirm`);
    expect(JSON.parse(init.body as string)).toEqual({ signedEvents: [{ id: 'x' }] });
  });
});

describe('readPrivatePackTemplate', () => {
  // The shape the portal's `private_emoji_packs` hands over.
  const pack = (over: { tags?: string[][]; kind?: number; privateTags?: string[][] } = {}) => ({
    template: { kind: over.kind ?? 30030, content: '', tags: over.tags ?? [['d', 'pack-0123456789ab']], created_at: 1 },
    privateTags: over.privateTags ?? [
      ['title', 'Guild emoji'],
      ['name', 'Guild emoji'],
      ['image', 'https://cdn.discordapp.com/icons/1/a.png'],
      ['picture', 'https://cdn.discordapp.com/icons/1/a.png'],
      ['emoji', 'party_blob', 'https://cdn.discordapp.com/emojis/2.png'],
    ],
  });

  it("takes the portal's pack: its random d, and the tags that go inside the encryption", async () => {
    const { readPrivatePackTemplate } = await load();
    const read = readPrivatePackTemplate(pack());
    expect(read?.identifier).toBe('pack-0123456789ab');
    expect(read?.privateTags).toEqual(pack().privateTags);
  });

  it('refuses anything that would publish more than a private pack', async () => {
    const { readPrivatePackTemplate } = await load();
    const refused = [
      pack({ kind: 3 }), // a follow list, not a pack
      pack({ tags: [['d', 'pack-0123456789ab'], ['title', 'Guild emoji']] }), // a title in the open
      pack({ tags: [['d', 'guild-emoji']] }), // a d that names the server
      pack({ tags: [] }),
      pack({ privateTags: [['p', 'f'.repeat(64)]] }), // not a pack's own tag
      pack({ privateTags: [['emoji', 'bad name', 'https://cdn.discordapp.com/emojis/2.png']] }),
      pack({ privateTags: [['emoji', 'blob', 'http://127.0.0.1/x.png']] }), // not https
      pack({ privateTags: [['title', 'Guild emoji']] }), // no emoji at all
    ];
    for (const p of refused) expect(readPrivatePackTemplate(p)).toBeNull();
  });
});

describe('readOwnerSignTemplates', () => {
  // What the portal's `prepare` hands the owner to sign, for a salt the client chose.
  const owner = getPublicKey(generateSecretKey());
  const ownerSalt = bytesToHex(random32());
  const cid = communityIdOf(hexToBytes(owner), hexToBytes(ownerSalt));
  const root = random32();
  const minted = { ownerSalt, communityRoot: bytesToHex(root) };
  const guestbookKey = guestbookGroupKey(root, cid, 0).convKey;
  const edition = (vsk: string, over: Partial<Parameters<typeof buildEditionRumor>[0]> = {}) =>
    buildEditionRumor({ vsk, entityId: random32(), version: 1n, content: '{}', actorPubkey: owner, binding: editionBinding(cid), ...over });
  const plaintext = (rumor: NostrRumor) => ({
    purpose: 'edition',
    template: { kind: KIND_SEAL_PLAINTEXT, content: JSON.stringify(rumor), tags: [] as string[][], created_at: rumor.created_at },
  });
  const rumor = (over: Partial<Parameters<typeof buildRumor>[0]> = {}) =>
    buildRumor({ kind: KIND_JOIN_LEAVE, content: 'join', tags: [], pubkey: owner, ms: 1_700_000_000_123, ...over });
  const sealed = (r: NostrRumor, key = guestbookKey) => ({
    purpose: 'owner-join',
    template: { kind: KIND_SEAL_ENCRYPTED, content: nip44Encrypt(JSON.stringify(r), key), tags: [] as string[][], created_at: r.created_at },
  });
  const founding = () => [
    plaintext(edition(VSK_METADATA, { entityId: cid })),
    plaintext(edition(VSK_RANKED_ROLE)),
    plaintext(edition(VSK_RANKED_ROLE)),
    plaintext(edition(VSK_GRANT)),
    plaintext(edition(VSK_INVITE_REGISTRY)),
    sealed(rumor()),
  ];
  const withAt = (i: number, t: ReturnType<typeof founding>[number]) => founding().map((x, j) => (j === i ? t : x));

  it("hands the signer an import's founding seals, as checked and nothing more", async () => {
    const { readOwnerSignTemplates } = await load();
    const templates = founding();
    const padded = templates.map((t) => ({ ...t, template: { ...t.template, pubkey: 'f'.repeat(64), id: '0'.repeat(64) } }));
    expect(readOwnerSignTemplates(padded, owner, minted)).toEqual(templates.map((t) => t.template));
  });

  it('refuses any other event in their place', async () => {
    const { readOwnerSignTemplates } = await load();
    for (const kind of [0, 1, 3, 5, 27235]) {
      expect(readOwnerSignTemplates(withAt(5, { purpose: 'owner-join', template: { ...founding()[5].template, kind } }), owner, minted)).toBeNull();
    }
    expect(readOwnerSignTemplates(founding().slice(0, 5), owner, minted)).toBeNull();
    expect(readOwnerSignTemplates([...founding(), plaintext(edition(VSK_GRANT))], owner, minted)).toBeNull();
  });

  it("refuses an edition that isn't the owner's first, for the Community their salt names", async () => {
    const { readOwnerSignTemplates } = await load();
    const refused = [
      edition(VSK_GRANT, { actorPubkey: getPublicKey(generateSecretKey()) }), // another author
      edition(VSK_GRANT, { binding: editionBinding(random32()) }), // another community
      edition(VSK_GRANT, { binding: undefined }), // unmarked, so bound to none
      edition(VSK_GRANT, { version: 2n }), // a later version of something that exists
      edition(VSK_BANLIST), // not something an import founds
    ];
    for (const r of refused) expect(readOwnerSignTemplates(withAt(3, plaintext(r)), owner, minted)).toBeNull();
    // Every edition aimed alike at a Community the owner already has: its id isn't the salt's.
    const existing = random32();
    const elsewhere = [VSK_METADATA, VSK_RANKED_ROLE, VSK_RANKED_ROLE, VSK_GRANT, VSK_INVITE_REGISTRY].map((vsk) =>
      plaintext(edition(vsk, { binding: editionBinding(existing), ...(vsk === VSK_METADATA ? { entityId: existing } : {}) })),
    );
    expect(readOwnerSignTemplates([...elsewhere, sealed(rumor())], owner, minted)).toBeNull();
  });

  it("refuses an encrypted seal that opens to anything but the owner's own Join", async () => {
    const { readOwnerSignTemplates } = await load();
    const other = getPublicKey(generateSecretKey());
    const refused = [
      sealed(rumor({ kind: KIND_MESSAGE, content: 'gm' })), // a message as the owner
      sealed(rumor({ content: 'leave' })),
      sealed(rumor({ pubkey: other })), // someone else's Join
      sealed(rumor({ tags: [['invite', other, 'x']] })),
      sealed(rumor({ ms: null, createdAtSecs: 1_700_000_000 })), // no ms
      sealed(rumor({ ms: null, createdAtSecs: 1_700_000_000, tags: [['ms', '012']] })), // not how readers spell it
      sealed(rumor(), guestbookGroupKey(random32(), cid, 0).convKey), // under another plane's key
      { purpose: 'owner-join', template: { ...founding()[5].template, content: 'A'.repeat(300) } },
    ];
    for (const t of refused) expect(readOwnerSignTemplates(withAt(5, t), owner, minted)).toBeNull();
    const forged = { ...rumor(), content: 'leave' }; // its id no longer matches
    expect(readOwnerSignTemplates(withAt(5, sealed(forged)), owner, minted)).toBeNull();
    // Without the root there is no opening it, so nothing is signed.
    expect(readOwnerSignTemplates(founding(), owner, { ownerSalt, communityRoot: undefined })).toBeNull();
  });

  it('refuses a seal with tags, a second encrypted seal, or a missing entry', async () => {
    const { readOwnerSignTemplates } = await load();
    const tagged = withAt(1, { ...founding()[1], template: { ...founding()[1].template, tags: [['p', owner]] } });
    const missing = founding().map((t, i) => (i === 2 ? null : t)) as unknown as ReturnType<typeof founding>;
    for (const templates of [tagged, withAt(1, sealed(rumor())), missing]) expect(readOwnerSignTemplates(templates, owner, minted)).toBeNull();
  });
});
