import { describe, expect, it } from "vitest";

import { rootVerdict } from "@/concord/lib/rootAuth";
import { hexKey, TestCommunity } from "@/test/concordEditions";

describe("rootVerdict (CORD-05 §1)", () => {
  const c = new TestCommunity();
  const at = (rootEpoch: bigint) => ({ idHex: c.idHex, owner: c.owner, rootEpoch });
  const metadata = (author: string, marked = true) => c.edition({ vsk: "0", eid: c.id, author, content: { name: "t" }, marked });
  const role = (author: string) => c.role(hexKey(), "a", 0n, { author });

  it("takes a genesis root only with the owner's metadata edition under it", () => {
    expect(rootVerdict([metadata(c.owner)], at(0n), true)).toBe("anchored");
    expect(rootVerdict([metadata(hexKey()), role(c.owner)], at(0n), true)).toBe("forged");
    const sibling = new TestCommunity(c.owner);
    const theirs = sibling.edition({ vsk: "0", eid: sibling.id, author: c.owner, content: { name: "t" } });
    expect(rootVerdict([theirs], at(0n), true), "another Community's genesis sits at another coordinate").toBe("forged");
  });

  it("takes a rotated root by a metadata edition at its coordinate and any owner-signed edition", () => {
    expect(rootVerdict([metadata(hexKey()), role(c.owner)], at(2n), true)).toBe("anchored");
    expect(rootVerdict([metadata(hexKey(), false), role(c.owner)], at(2n), true), "an unmarked plane anchors alike").toBe("anchored");
    expect(rootVerdict([metadata(hexKey())], at(2n), true)).toBe("forged");
    expect(rootVerdict([role(c.owner)], at(2n), true)).toBe("forged");
  });

  it("draws forged from absence only on a plane read whole, and nothing opened is unread", () => {
    expect(rootVerdict([], at(0n), true)).toBe("unread");
    expect(rootVerdict([role(c.owner)], at(0n), false)).toBe("unread");
    expect(rootVerdict([metadata(c.owner)], at(0n), false), "what anchors needs no whole read").toBe("anchored");
  });
});
