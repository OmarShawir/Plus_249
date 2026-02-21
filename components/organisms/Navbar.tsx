'use client'

import { useState, useEffect, useRef } from 'react'
import Image from 'next/image'
import { Search, Sun, Moon, X } from 'lucide-react'
import { useTheme } from '@/components/atoms/ThemeProvider'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import Fuse from 'fuse.js'
import data from '@/lib/data.json'

type SearchResult = {
  id: string
  title: string
  category: string
  icon: string
}

const allSubjects: SearchResult[] = Object.values(data.subjects).map((s) => ({
  id: s.id,
  title: s.title,
  category: '',
  icon: s.icon,
}))

const fuse = new Fuse(allSubjects, {
  keys: ['title'],
  threshold: 0.4,
})

export default function Navbar() {
  const { theme, toggleTheme } = useTheme()
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState<SearchResult[]>([])
  const [isSearchOpen, setIsSearchOpen] = useState(false)
  const searchRef = useRef<HTMLDivElement>(null)
  const router = useRouter()

  useEffect(() => {
    if (searchQuery.trim()) {
      const results = fuse.search(searchQuery).map((r) => r.item)
      setSearchResults(results)
    } else {
      setSearchResults([])
    }
  }, [searchQuery])

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (searchRef.current && !searchRef.current.contains(e.target as Node)) {
        setIsSearchOpen(false)
        setSearchQuery('')
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  return (
    <nav
      className="fixed top-0 left-0 right-0 z-50 border-b"
      style={{
        backgroundColor: 'var(--bg-card)',
        borderColor: 'var(--border)',
        backdropFilter: 'blur(12px)',
        WebkitBackdropFilter: 'blur(12px)',
      }}
    >
      <div className="max-w-6xl mx-auto px-4 h-14 flex items-center justify-between gap-4">
        {/* Logo */}
        <Link href="/" className="flex items-center gap-2 shrink-0">
          <Image
            src="/logo.svg"
            alt="+249"
            width={36}
            height={36}
            className="rounded-lg"
            priority
          />
          <span className="font-bold text-base hidden sm:block" style={{ color: 'var(--text-primary)' }}>
            +249
          </span>
        </Link>

        {/* Search Bar */}
        <div ref={searchRef} className="relative flex-1 max-w-sm">
          <div className="relative">
            <Search
              className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400"
              size={16}
            />
            <input
              type="text"
              placeholder="ابحث عن مادة..."
              value={searchQuery}
              onFocus={() => setIsSearchOpen(true)}
              onChange={(e) => {
                setSearchQuery(e.target.value)
                setIsSearchOpen(true)
              }}
              className="w-full pr-10 pl-4 py-2 text-sm rounded-xl border focus:outline-none focus:ring-2 focus:ring-brand-500"
              style={{
                backgroundColor: 'var(--bg-secondary)',
                borderColor: 'var(--border)',
                color: 'var(--text-primary)',
              }}
            />
            {searchQuery && (
              <button
                onClick={() => {
                  setSearchQuery('')
                  setIsSearchOpen(false)
                }}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
              >
                <X size={14} />
              </button>
            )}
          </div>

          {/* Search Dropdown */}
          {isSearchOpen && searchResults.length > 0 && (
            <div
              className="absolute top-full mt-1 right-0 left-0 rounded-xl shadow-xl border overflow-hidden z-50 animate-fade-in"
              style={{
                backgroundColor: 'var(--bg-card)',
                borderColor: 'var(--border)',
              }}
            >
              {searchResults.map((result) => (
                <button
                  key={result.id}
                  onClick={() => {
                    router.push(`/${result.id}`)
                    setIsSearchOpen(false)
                    setSearchQuery('')
                  }}
                  className="w-full flex items-center gap-3 px-4 py-3 text-sm hover:bg-brand-50 dark:hover:bg-brand-950 transition-colors text-right"
                  style={{ color: 'var(--text-primary)' }}
                >
                  <span className="text-lg">{result.icon}</span>
                  <span className="font-medium">{result.title}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Theme Toggle */}
        <button
          onClick={toggleTheme}
          className="p-2 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors shrink-0"
          aria-label="تبديل الوضع"
        >
          {theme === 'light' ? (
            <Moon size={18} style={{ color: 'var(--text-secondary)' }} />
          ) : (
            <Sun size={18} style={{ color: 'var(--text-secondary)' }} />
          )}
        </button>
      </div>
    </nav>
  )
}
