declare module 'libheif-js/libheif-wasm/libheif.js' {
  export interface HeifEnumValue {
    readonly value: number;
  }
  export interface HeifError {
    readonly code: HeifEnumValue;
    readonly subcode: HeifEnumValue;
    readonly message: string;
  }
  export interface HeifContext {
    readonly $$?: { readonly ptr: number };
  }
  export interface HeifImageHandle {
    readonly $$?: { readonly ptr: number };
    readonly code?: HeifEnumValue | number;
    readonly message?: string;
  }
  export interface HeifDecodedChannel {
    readonly id: HeifEnumValue;
    readonly width: number;
    readonly height: number;
    readonly stride: number;
    readonly data: Uint8Array;
  }
  export interface HeifDecodedImage {
    readonly image?: unknown;
    readonly width?: number;
    readonly height?: number;
    readonly channels?: HeifDecodedChannel[];
    readonly code?: HeifEnumValue | number;
    readonly message?: string;
  }
  export interface LibHeifModule {
    readonly heif_error_code: { readonly heif_error_Ok: HeifEnumValue };
    readonly heif_colorspace: { readonly heif_colorspace_RGB: HeifEnumValue };
    readonly heif_chroma: {
      readonly heif_chroma_interleaved_RGBA: HeifEnumValue;
      readonly heif_chroma_interleaved_RRGGBBAA_LE: HeifEnumValue;
    };
    readonly heif_channel: { readonly heif_channel_interleaved: HeifEnumValue };
    heif_context_alloc(): HeifContext | null;
    heif_context_free(ctx: HeifContext): void;
    heif_context_read_from_memory(ctx: HeifContext, data: Uint8Array | string): HeifError;
    heif_js_context_get_primary_image_handle(ctx: HeifContext): HeifImageHandle | null;
    heif_js_context_get_image_handle(ctx: HeifContext, id: number): HeifImageHandle | null;
    heif_js_context_get_list_of_top_level_image_IDs(ctx: HeifContext): number[] | { readonly code?: unknown };
    heif_image_handle_get_width(handle: HeifImageHandle): number;
    heif_image_handle_get_height(handle: HeifImageHandle): number;
    heif_image_handle_release(handle: HeifImageHandle): void;
    heif_js_decode_image2(handle: HeifImageHandle, colorspace: HeifEnumValue, chroma: HeifEnumValue): HeifDecodedImage | null;
    heif_image_release(image: unknown): void;
    _heif_image_handle_get_luma_bits_per_pixel?(handlePtr: number): number;
  }
  export default function libheif(options?: {
    wasmBinary?: Uint8Array;
    print?: (text: string) => void;
    printErr?: (text: string) => void;
  }): Promise<LibHeifModule>;
}
