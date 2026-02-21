'use client'

import { useState } from 'react'
import { Play, Clock } from 'lucide-react'

type Props = {
  videoId: string
  title: string
  duration?: string
}

export default function VideoCard({ videoId, title, duration }: Props) {
  const [isLoaded, setIsLoaded] = useState(false)
  const thumbnail = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`

  return (
    <div className="rounded-xl overflow-hidden border" style={{ borderColor: 'var(--border)' }}>
      {/* Thumbnail / Player */}
      <div className="relative aspect-video bg-black">
        {isLoaded ? (
          <iframe
            src={`https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&rel=0&modestbranding=1`}
            title={title}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            className="w-full h-full"
            loading="lazy"
          />
        ) : (
          <button
            onClick={() => setIsLoaded(true)}
            className="relative w-full h-full group"
            aria-label={`تشغيل: ${title}`}
          >
            {/* Thumbnail */}
            <img
              src={thumbnail}
              alt={title}
              className="w-full h-full object-cover"
              loading="lazy"
            />
            {/* Overlay */}
            <div className="absolute inset-0 bg-black/30 flex items-center justify-center group-hover:bg-black/40 transition-colors">
              <div className="w-14 h-14 rounded-full flex items-center justify-center shadow-xl group-hover:scale-110 transition-transform" style={{ backgroundColor: '#007EA7' }}>
                <Play size={20} fill="white" className="text-white mr-[-2px]" />
              </div>
            </div>
            {/* Duration badge */}
            {duration && (
              <div className="absolute bottom-2 left-2 bg-black/80 text-white text-xs px-2 py-1 rounded flex items-center gap-1">
                <Clock size={10} />
                {duration}
              </div>
            )}
          </button>
        )}
      </div>

      {/* Title */}
      <div className="p-3" style={{ backgroundColor: 'var(--bg-card)' }}>
        <p className="text-sm font-semibold line-clamp-2" style={{ color: 'var(--text-primary)' }}>
          {title}
        </p>
      </div>
    </div>
  )
}
