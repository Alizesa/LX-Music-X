/** QQ 的同一个字段可能是明文、Base64 或 QRC。未能解码的载荷不能作为纯文本展示。 */
export const isReadableLyric = (text: string) => !/[^\t\n\r\u0020-\u007e\u00a0-\ufffc]/.test(text)

export const readQQLyricPayload = (text: string): { text: string, qrc?: string } => {
  if (!text || !isReadableLyric(text)) return { text: '' }
  if (!/^[a-z\d+/\s=]+$/i.test(text) || /^[a-z]{1,4}$/i.test(text)) return { text }
  const compact = text.replace(/\s/g, '')
  if (!/^[a-z\d+/]+={0,2}$/i.test(compact)) return { text }
  // 不把多行短歌词拼成一个疑似编码块，例如 Fade 重复四行。
  const block = compact === text || /^\S{16,}[\r\n]/.test(text)
  if (block && compact.length % 16 === 0 && /^[\da-f]+$/i.test(compact)) return { text: '', qrc: compact }

  // 容忍折行和省略的尾部填充。Buffer 会忽略坏字符，需校验回编码及 UTF-8。
  const body = compact.replace(/=+$/, '')
  const padded = body.padEnd(Math.ceil(body.length / 4) * 4, '=')
  const encoded = compact.endsWith('=') || (block && body.length >= 20 && /[\d+/]/.test(body))
  const invalid = { text: encoded ? '' : text }
  if (body.length % 4 === 1 || compact.length > padded.length) return invalid
  const bytes = Buffer.from(padded, 'base64')
  const decoded = bytes.toString('utf8')
  if (!isReadableLyric(decoded) || !decoded.trim() || bytes.toString('base64') !== padded) return invalid

  // nobase64=1 也能收到编码歌词，但不能仅凭字母表把 Only 等单词解成另一串可打印字符。
  if (!encoded && /^[a-z\s]+$/i.test(text) && !decoded.includes('[') && !/[\s\u0080-\uffff]/.test(decoded)) return { text }
  return { text: decoded }
}
