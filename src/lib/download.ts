// Text als Datei herunterladen (Export von Presets u. Ä.) — ohne Server, über eine
// Objekt-URL und einen unsichtbaren Link.

export function downloadText(filename: string, text: string, type = 'application/json'): void {
  const blob = new Blob([text], { type })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}
