import QRCode from 'qrcode';

/** Use a lower-density symbol for clean screen display. Encode the entire invite as-is. */
export function renderMobilePairingQr(link: string): Promise<string> {
  return QRCode.toDataURL(link, { errorCorrectionLevel: 'L', margin: 4, scale: 8 });
}
