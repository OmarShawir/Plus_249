import Image from 'next/image'
import { Heart } from 'lucide-react'

export default function Footer() {
  return (
    <footer
      className="border-t mt-16 py-8 text-center"
      style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-secondary)' }}
    >
      <div className="max-w-6xl mx-auto px-4">
        <Image
          src="/logo.svg"
          alt="+249"
          width={48}
          height={48}
          className="mx-auto mb-4 rounded-lg"
        />
        <div className="flex items-center justify-center gap-2 text-sm mb-2" style={{ color: 'var(--text-secondary)' }}>
          تم التطوير بـ <Heart size={14} className="text-red-500 fill-red-500" /> لـ{' '}
          <span className="font-semibold" style={{ color: 'var(--brand)' }}>طلاب السودان</span>
        </div>
        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
          منصة تعليمية مجانية 100% • بدون إعلانات • بدون تسجيل
        </p>
        <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
          جميع الحقوق محفوظة © 2025 • إعداد Omar Shawir
        </p>
      </div>
    </footer>
  )
}
