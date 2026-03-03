import Link from 'next/link'
import { BookOpen, FileText, Clock, Video } from 'lucide-react'
import data from '@/lib/data.json'

const stats = [
  { icon: Video, label: 'فيديو تعليمي', value: data.stats.videos },
  { icon: Clock, label: 'امتحان سابق', value: data.stats.exams },
  { icon: FileText, label: 'ورقة عمل', value: data.stats.worksheets },
  { icon: BookOpen, label: 'مادة دراسية', value: data.stats.subjects },
]

export default function HeroSection() {
  return (
    <section className="relative overflow-hidden pt-14">
      {/* Background */}
      <div
        className="relative"
        style={{
          background: 'linear-gradient(135deg, #007EA7 0%, #006a8e 50%, #005574 100%)',
        }}
      >
        {/* Decorative pattern */}
        <div
          className="absolute inset-0 opacity-10"
          style={{
            backgroundImage: `url("data:image/svg+xml,%3Csvg width='60' height='60' viewBox='0 0 60 60' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none' fill-rule='evenodd'%3E%3Cg fill='%23ffffff' fill-opacity='1'%3E%3Cpath d='M36 34v-4h-2v4h-4v2h4v4h2v-4h4v-2h-4zm0-30V0h-2v4h-4v2h4v4h2V6h4V4h-4zM6 34v-4H4v4H0v2h4v4h2v-4h4v-2H6zM6 4V0H4v4H0v2h4v4h2V6h4V4H6z'/%3E%3C/g%3E%3C/g%3E%3C/svg%3E")`,
          }}
        />

        <div className="relative max-w-6xl mx-auto px-4 py-16 text-center">
          {/* Badge */}
          <div className="inline-flex items-center gap-2 bg-white/20 backdrop-blur-sm text-white text-sm font-medium px-4 py-1.5 rounded-full mb-6">
            <span className="w-2 h-2 bg-green-400 rounded-full animate-pulse" />
            مجاني 100% • بدون إعلانات • بدون تسجيل
          </div>

          <h1 className="text-3xl sm:text-4xl md:text-5xl font-extrabold text-white mb-3 text-balance">
            كل مواد الشهادة السودانية
            <br />
            <br />
            <span className="text-teal-200">في مكان واحد</span>
          </h1>

          <p className="text-teal-100 text-base sm:text-lg mb-8 max-w-xl mx-auto">
            <br />
            كتب + أوراق عمل + امتحانات سابقة + فيديوهات تعليمية
          </p>

          <Link
            href="#subjects"
            className="inline-flex items-center gap-2 bg-white text-teal-700 font-bold px-8 py-3 rounded-xl hover:bg-teal-50 transition-colors shadow-lg text-base"
          >
            ابدأ المذاكرة
            <BookOpen size={18} />
          </Link>

          {/* Stats */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-10 max-w-2xl mx-auto">
            {stats.map(({ icon: Icon, label, value }) => (
              <div
                key={label}
                className="bg-white/15 backdrop-blur-sm rounded-xl p-4 text-center"
              >
                <div className="text-2xl font-extrabold text-white">{value}</div>
                <div className="text-teal-100 text-xs mt-1 flex items-center justify-center gap-1">
                  <Icon size={12} />
                  {label}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}
