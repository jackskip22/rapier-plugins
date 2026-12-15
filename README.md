# JPEG XL for Obsidian

For videos, see [Video Shrinker for Obsidian](https://obsidian.md/plugins?id=video-shrinker): it trims videos without re-encoding, edits their details, and compresses and converts them, offline and free.

Open `.jxl` pictures in your notes, and convert PNG, JPEG, WebP, GIF and HEIC files to smaller JPEG XL files, as you paste or across the vault. Animated JPEG XL plays, including the files made from GIFs. Every feature is free in Obsidian.

![A .jxl picture embedded in a note](obsidian/docs/embed.png)
![Convert all pictures: the plan, before anything changes](obsidian/docs/convert.png)
![Plugin settings](obsidian/docs/settings.png)

## Install

Settings, Community plugins, Browse, search for "JPEG XL", Install, Enable.

## What it saves

One file each, converted by this plugin at its defaults (quality High). WebP made with Pillow 12.3: lossless for screenshots and the animation, quality 90 for photographs. Not an average.

| Picture | Original | WebP | JPEG XL |
|---|---|---|---|
| Screenshot of a note, 2200 × 1520 PNG | 192 KB | 56 KB | **36 KB**, every pixel kept |
| Screenshot of code, 1960 × 840 PNG | 175 KB | 57 KB | **39 KB**, every pixel kept |
| Phone photo pasted as a 2560 × 1920 PNG | 7.63 MB | 893 KB | **789 KB**, quality 90 |
| Phone photo, 12.5 MP JPEG | 5.44 MB | 1.83 MB, re-encoded with loss | **4.85 MB**, the JPEG restores exactly |
| Animated GIF, 24 frames, 360 × 160 | 77 KB | 66 KB | **37 KB**, every pixel kept |

Animated GIFs, animated PNGs and lossless animated WebPs become animated JPEG XL, with every frame, its time and the loop count. Videos in the vault (MP4, MOV, WebM and MKV) convert to animated JPEG XL beside the original, trimmed and resized first. A picture already saved with loss (a lossy WebP) is left as it is. A picture is replaced only if the new file is smaller.

## Your files

- Everything runs on your device. No network, no telemetry. No file leaves your vault. Feedback in the plugin's settings opens your own browser only when you press Report.
- Nothing is overwritten. Each new picture is read back and checked against the original before any link changes. Originals stay unless you turn on **Remove originals**, and then they go to Obsidian's trash.
- **Undo the last conversion** puts the links back.
- A converted vault opens on another device only where this plugin is installed.

## Commands

Convert this picture · Convert this video · Convert all pictures in this note · Convert all pictures in the vault · Convert this picture back to PNG · Restore the original JPEG · Undo the last conversion

Made with [rapier-jxl](https://github.com/jackskip22/rapier-jxl), which is MIT licensed. The plugin is AGPL-3.0-only: [obsidian/LICENSE](obsidian/LICENSE).

Convert pictures online at [rapier.website/jxl](https://rapier.website/jxl). For EmDash sites: the [EmDash JPEG XL Image Optimizer plugin](https://plugins.emdashcms.com/plugins/@rapier.website/jxl).

---

Part of [Rapier](https://rapier.website). [Privacy and terms](PRIVACY.md).
