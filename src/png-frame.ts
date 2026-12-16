// Trusted local worker supplies PNGs. Check framing and IHDR without decoding pixel data.
export function checkPngFrame(data: string, width: number, height: number) {
  if (data.length < 76 || data.length % 4 !== 0 || /[^A-Za-z0-9+/]/.test(data.slice(0, -2))
      || !/^(?:[A-Za-z0-9+/]{2}|[A-Za-z0-9+/]=|==)$/.test(data.slice(-2)))
    throw new Error("Incomplete PNG frame");
  const header = Buffer.from(data.slice(0, 32), "base64");
  const end = Buffer.from(data.slice(-20), "base64").subarray(-12);
  if (end.toString("hex") !== "0000000049454e44ae426082")
    throw new Error("Incomplete PNG frame");
  if (header.length !== 24 || header.toString("hex", 0, 16) !== "89504e470d0a1a0a0000000d49484452"
      || header.readUInt32BE(16) !== width || header.readUInt32BE(20) !== height)
    throw new Error("Image dimensions disagree with capture");
}
