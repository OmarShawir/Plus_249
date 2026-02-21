'use client'

import { useEffect } from 'react'
import { addToRecentlyViewed } from '@/components/molecules/RecentlyViewed'

export default function RecentlyViewedTracker({
  id,
  title,
  icon,
}: {
  id: string
  title: string
  icon: string
}) {
  useEffect(() => {
    addToRecentlyViewed(id, title, icon)
  }, [id, title, icon])

  return null
}
