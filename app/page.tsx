import Navbar from '@/components/organisms/Navbar'
import HeroSection from '@/components/organisms/HeroSection'
import SubjectCard from '@/components/molecules/SubjectCard'
import RecentlyViewed from '@/components/molecules/RecentlyViewed'
import Footer from '@/components/organisms/Footer'
import data from '@/lib/data.json'

export default function HomePage() {
  return (
    <main>
      <Navbar />
      <HeroSection />
      <RecentlyViewed />

      <div id="subjects" className="max-w-6xl mx-auto px-4 py-8 space-y-12">
        {data.categories.map((category) => {
          const subjects = category.subjects
            .map((id) => (data.subjects as any)[id])
            .filter(Boolean)

          return (
            <section key={category.id}>
              {/* Category Header */}
              <div className="flex items-center gap-3 mb-6">
                <div>
                  <div className="flex items-center gap-3">
                    <h2
                      className="text-xl font-extrabold px-4 py-1.5 rounded-xl text-white"
                      style={{ backgroundColor: '#007EA7' }}
                    >
                      {category.title}
                    </h2>
                  </div>
                  <p className="text-sm mt-1.5 mr-1" style={{ color: 'var(--text-muted)' }}>
                    {category.subtitle}
                  </p>
                </div>
              </div>

              {/* Subject Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {subjects.map((subject, idx) => (
                  <SubjectCard key={subject.id} subject={subject} index={idx} />
                ))}
              </div>
            </section>
          )
        })}
      </div>

      <Footer />
    </main>
  )
}

