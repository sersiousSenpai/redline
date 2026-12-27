// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

/** What an <img> can draw, by its name. */
export const isPicture = (path: string) => /\.(png|jpe?g|gif|webp|bmp|svg|heic|avif|tiff?)$/i.test(path);

/** Data URLs for attachment files, read once per path: a card that remounts
 *  (a tab switch, a reload of the thread) draws its picture from memory. The
 *  newest few are kept, by count and by size (a full-window screenshot is
 *  megabytes as a URL); an older one is read again if it scrolls back. */
const pictures = new Map<string, Promise<string | null>>();
const pictureSizes = new Map<string, number>();
const PICTURES_KEEP = 24;
const PICTURE_CHARS_KEEP = 16_000_000;
/** A picture file's bytes as a URL an <img> can draw. */
export function pictureUrl(path: string, base64: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return `data:image/${{ jpg: "jpeg", jpeg: "jpeg", gif: "gif", webp: "webp", svg: "svg+xml", heic: "heic", avif: "avif", bmp: "bmp", tif: "tiff", tiff: "tiff" }[ext] ?? "png"};base64,${base64}`;
}
function picture(path: string): Promise<string | null> {
  const kept = pictures.get(path);
  if (kept) return kept;
  const read = invoke<{ data: string | null }>("read_file_base64", { path }).then(
    (file) => (file.data ? pictureUrl(path, file.data) : null),
    () => null,
  );
  pictures.set(path, read);
  void read.then((url) => {
    if (pictures.get(path) !== read) return;
    pictureSizes.set(path, url?.length ?? 0);
    trimPictures();
  });
  trimPictures();
  return read;
}
/** Oldest first, down to the count and the size; the newest always stays. */
function trimPictures() {
  let size = 0;
  for (const chars of pictureSizes.values()) size += chars;
  for (const path of pictures.keys()) {
    if (pictures.size === 1 || (pictures.size <= PICTURES_KEEP && size <= PICTURE_CHARS_KEEP)) return;
    size -= pictureSizes.get(path) ?? 0;
    pictureSizes.delete(path);
    pictures.delete(path);
  }
}

/** The picture at `path`, once read; null until then, and if it can't be. */
export function usePicture(path: string): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    void picture(path).then((next) => { if (current) setUrl(next); });
    return () => { current = false; };
  }, [path]);
  return url;
}

/** Its size in pixels, read off the picture itself. */
export async function pictureSize(path: string): Promise<{ width: number; height: number }> {
  const url = await picture(path);
  if (!url) throw new Error("That image can't be read, or is too large to attach.");
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => reject(new Error("That image can't be read."));
    img.src = url;
  });
}
