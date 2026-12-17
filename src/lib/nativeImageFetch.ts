import { Capacitor, registerPlugin } from "@capacitor/core";

/** `ImageFetchPlugin.java`: an image's bytes from a host without CORS, under `ImageFetch.java`'s rules. */
interface ArmadaImageFetchPlugin {
  fetchImage(opts: { url: string; userAgent?: string }): Promise<{ type?: string; data?: string }>;
}

let plugin: ArmadaImageFetchPlugin | undefined;

/** Android only, and only an APK that carries the plugin. */
export function canFetchNativeImages(): boolean {
  return Capacitor.getPlatform() === "android" && Capacitor.isPluginAvailable("ArmadaImageFetch");
}

/**
 * Base64 to bytes without a callback per character: `Uint8Array.from(atob(s), fn)`
 * took ~0.5 s of main thread per 4 MB image, enough to stall a phone scrolling
 * past a screenful of avatars. Native `fromBase64` where the WebView has it.
 */
export function base64ToBytes(data: string): Uint8Array<ArrayBuffer> {
  const native = (Uint8Array as { fromBase64?: (s: string) => Uint8Array<ArrayBuffer> }).fromBase64;
  if (native) return native(data);
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/** An image's bytes through the app, for a host without CORS. Null when refused or unavailable. */
export async function fetchNativeImage(url: string): Promise<Blob | null> {
  try {
    plugin ??= registerPlugin<ArmadaImageFetchPlugin>("ArmadaImageFetch");
    const out = await plugin.fetchImage({ url, userAgent: navigator.userAgent });
    if (!out.data || !out.type) return null;
    return new Blob([base64ToBytes(out.data)], { type: out.type });
  } catch {
    return null;
  }
}
