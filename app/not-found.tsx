import Link from 'next/link'

export default function NotFound() {
  return (
    <main className="min-h-screen flex items-center justify-center px-4" style={{ backgroundColor: 'var(--bg-primary)' }}>
      <div className="text-center">
        <div className="text-6xl mb-4">📚</div>
        <h2 className="text-2xl font-extrabold mb-2" style={{ color: 'var(--text-primary)' }}>
          الصفحة غير موجودة
        </h2>
        <p className="mb-6" style={{ color: 'var(--text-muted)' }}>
          لم نجد المادة التي تبحث عنها
        </p>
        <Link
          href="/"
          className="px-6 py-3 text-white font-semibold rounded-xl hover:opacity-90 transition-opacity"
          style={{ backgroundColor: '#007EA7' }}
        >
          العودة للرئيسية
        </Link>
      </div>
    </main>
  )
}
