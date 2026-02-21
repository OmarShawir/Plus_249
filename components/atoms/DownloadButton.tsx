'use client'

import { useState } from 'react'
import { Download, Loader2, CheckCircle, ExternalLink } from 'lucide-react'

type Props = {
  url: string
  title: string
  size?: string
  color?: string
}

export default function DownloadButton({ url, title, size, color = '#007EA7' }: Props) {
  const [state, setState] = useState<'idle' | 'loading' | 'done'>('idle')

  const handleDownload = async () => {
    setState('loading')
    
    // Google Drive download URL
    const downloadUrl = url.startsWith('http')
      ? url
      : `https://drive.google.com/uc?export=download&id=${url}`
    
    // Simulate brief loading for UX feedback
    await new Promise((r) => setTimeout(r, 600))
    
    window.open(downloadUrl, '_blank', 'noopener,noreferrer')
    setState('done')
    
    setTimeout(() => setState('idle'), 2000)
  }

  return (
    <button
      onClick={handleDownload}
      disabled={state === 'loading'}
      className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold text-white transition-all hover:opacity-90 active:scale-95 disabled:opacity-60"
      style={{ backgroundColor: color }}
    >
      {state === 'loading' ? (
        <>
          <Loader2 size={15} className="animate-spin" />
          جاري التحميل...
        </>
      ) : state === 'done' ? (
        <>
          <CheckCircle size={15} />
          تم الفتح
        </>
      ) : (
        <>
          <Download size={15} />
          تحميل
          {size && <span className="text-white/70 text-xs">({size})</span>}
        </>
      )}
    </button>
  )
}

export function ViewButton({ url, color = '#007EA7' }: { url: string; color?: string }) {
  const viewUrl = url.startsWith('http')
    ? url
    : `https://drive.google.com/file/d/${url}/preview`

  return (
    <a
      href={viewUrl}
      target="_blank"
      rel="noopener noreferrer"
      className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold border transition-all hover:opacity-80"
      style={{
        color,
        borderColor: color + '40',
        backgroundColor: color + '10',
      }}
    >
      <ExternalLink size={15} />
      عرض
    </a>
  )
}
