const inputLimit = 8 * 1024 * 1024
const outputLimit = 512 * 1024
const invalid = 'Choose a complete, non-animated PNG or JPEG screenshot.'

function imageType(type: string) {
  return type === 'image/png' || type === 'image/jpeg'
}

// Only for reading back previously re-encoded images. Imports always go through prepareScreenshot.
export function isScreenshot(blob: unknown): blob is Blob {
  return blob instanceof Blob && imageType(blob.type) && blob.size > 0 && blob.size <= outputLimit
}

type Size = { width: number; height: number }

function pngSize(data: DataView): Size | undefined {
  if (
    data.byteLength < 57 ||
    data.getUint32(0) !== 0x89504e47 ||
    data.getUint32(4) !== 0x0d0a1a0a ||
    data.getUint32(8) !== 13 ||
    data.getUint32(12) !== 0x49484452 // IHDR
  )
    return
  // Check chunk boundaries before decoding. Animated frames can have their own dimensions.
  let pixels = false
  for (let offset = 33; offset + 12 <= data.byteLength;) {
    const length = data.getUint32(offset)
    const tag = String.fromCharCode(...new Uint8Array(data.buffer, offset + 4, 4))
    offset += length + 12
    if (offset > data.byteLength) return
    if (['IHDR', 'acTL', 'fcTL', 'fdAT'].includes(tag)) return
    if (tag === 'IDAT' && length) pixels = true
    if (tag === 'IEND') {
      // Some decoders accept a damaged final chunk. Empty IEND has a fixed CRC.
      if (!pixels || length || offset !== data.byteLength || data.getUint32(offset - 4) !== 0xae426082) return
      return { width: data.getUint32(16), height: data.getUint32(20) }
    }
  }
}

function jpegSize(data: DataView): Size | undefined {
  const end = data.byteLength - 2
  if (end < 4 || data.getUint16(0) !== 0xffd8 || data.getUint16(end) !== 0xffd9) return
  let size: Size | undefined
  // Walk length-delimited segments, skipping any thumbnails embedded in EXIF.
  let offset = 2
  while (offset < end) {
    if (data.getUint8(offset++) !== 0xff) return
    while (offset < end && data.getUint8(offset) === 0xff) offset++
    if (offset + 3 > end) return
    const marker = data.getUint8(offset++)
    const length = data.getUint16(offset)
    if (length < 2 || offset + length > end) return
    if (marker === 0xda) {
      // Start of scan
      if (length < 8 || length !== 6 + 2 * data.getUint8(offset + 2) || offset + length === end) return
      return size
    }
    if (marker >= 0xc0 && marker <= 0xc2) {
      // Baseline, extended sequential or progressive
      if (size || length < 11 || length !== 8 + 3 * data.getUint8(offset + 7)) return
      size = { width: data.getUint16(offset + 5), height: data.getUint16(offset + 3) }
    } else if (!(marker >= 0xe0 && marker <= 0xef) && ![0xc4, 0xdb, 0xdd, 0xfe].includes(marker)) {
      // Only metadata, Huffman/quantization tables, restart intervals and comments are expected here.
      return
    }
    offset += length
  }
}

function encode(canvas: HTMLCanvasElement, quality?: number) {
  return new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, quality === undefined ? 'image/png' : 'image/jpeg', quality),
  )
}

async function compress(image: ImageBitmap): Promise<Blob | undefined> {
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const { width, height } = image
  let scale = Math.min(1, 2560 / Math.max(width, height), Math.sqrt(4_194_304 / (width * height)))
  try {
    for (let attempt = 0; attempt < 5; attempt++, scale *= 0.75) {
      canvas.width = Math.max(1, Math.floor(width * scale))
      canvas.height = Math.max(1, Math.floor(height * scale))
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
      // Preserve sharp text losslessly when possible. Use white behind transparency for JPEG.
      if (attempt === 0) {
        const png = await encode(canvas)
        if (isScreenshot(png)) return png
      }
      ctx.globalCompositeOperation = 'destination-over'
      ctx.fillStyle = 'white'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      for (const quality of [0.92, 0.78]) {
        const jpeg = await encode(canvas, quality)
        if (isScreenshot(jpeg)) return jpeg
      }
    }
  } finally {
    canvas.width = canvas.height = 0
  }
}

export async function prepareScreenshot(file: File): Promise<Blob> {
  if (!(file instanceof File) || !imageType(file.type) || !file.size) throw new Error(invalid)
  const extension = file.type === 'image/png' ? /\.png$/i : /\.(?:jpe?g|jpe|jfif)$/i
  if (file.name.includes('.') && !extension.test(file.name)) throw new Error(invalid)
  if (file.size > inputLimit) throw new Error('Choose a screenshot of 8 MiB or less.')
  let bytes: ArrayBuffer
  try {
    bytes = await file.arrayBuffer()
  } catch {
    throw new Error('Could not read the screenshot. Choose it again.')
  }
  if (bytes.byteLength !== file.size) throw new Error(invalid)
  const data = new DataView(bytes)
  const size = file.type === 'image/png' ? pngSize(data) : jpegSize(data)
  if (!size?.width || !size.height) throw new Error(invalid)
  if (size.width > 8192 || size.height > 8192 || size.width * size.height > 16_777_216)
    throw new Error('Crop the screenshot to at most 8192 px per side and 16,777,216 pixels total.')
  if (typeof createImageBitmap !== 'function') throw new Error('This browser cannot import screenshots.')

  // Decode exactly the bytes inspected above. Only canvas-generated pixels leave this function.
  let image: ImageBitmap
  try {
    image = await createImageBitmap(new Blob([bytes], { type: file.type }))
  } catch {
    throw new Error(invalid)
  }
  try {
    // EXIF orientation may swap width and height.
    if (
      (image.width === size.width && image.height === size.height) ||
      (image.width === size.height && image.height === size.width)
    ) {
      const output = await compress(image).catch(() => undefined)
      if (output) return output
    }
  } finally {
    image.close()
  }
  throw new Error('Could not prepare the screenshot. Try a smaller crop.')
}
