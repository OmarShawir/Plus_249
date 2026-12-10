import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { Suspense } from "react";
import Navbar from "@/components/organisms/Navbar";
import ResourceTabs from "@/components/molecules/ResourceTabs";
import Footer from "@/components/organisms/Footer";
import RecentlyViewedTracker from "@/components/atoms/RecentlyViewedTracker";
import { ArrowRight, BookOpen, FileText, Clock, Video } from "lucide-react";
import { getSubjectIcon } from "@/lib/subjectIcons";
import Link from "next/link";
import data from "@/lib/data.json";

type Props = {
  params: { subjectId: string };
};

// SSG: Generate all subject pages at build time
export async function generateStaticParams() {
  return Object.keys(data.subjects).map((id) => ({ subjectId: id }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const subject = (data.subjects as any)[params.subjectId];
  if (!subject) return { title: "مادة غير موجودة" };
  return {
    title: `${subject.title} | +249`,
    description: `كتب وأوراق عمل وامتحانات سابقة وفيديوهات مادة ${subject.title} للشهادة السودانية`,
  };
}

export default function SubjectPage({ params }: Props) {
  const subject = (data.subjects as any)[params.subjectId];
  if (!subject) notFound();

  const { books, worksheets, exams, videos } = subject.resources;

  const quickStats = [
    { icon: BookOpen, label: "كتاب", count: books.length },
    { icon: FileText, label: "ورقة عمل", count: worksheets.length },
    { icon: Clock, label: "امتحان سابق", count: exams.length },
    { icon: Video, label: "فيديو", count: videos.length },
  ];

  // Find the category this subject belongs to
  const category = data.categories.find((c) => c.subjects.includes(subject.id));

  return (
    <main>
      <Navbar />
      <RecentlyViewedTracker
        id={subject.id}
        title={subject.title}
        icon={subject.icon}
      />

      {/* Subject Hero */}
      <div
        className="pt-14"
        style={{
          background:
            "linear-gradient(135deg, #007EA7 0%, #006a8e 50%, #005574 100%)",
        }}
      >
        <div className="max-w-4xl mx-auto px-4 py-10">
          {/* Breadcrumb */}
          <nav className="flex items-center gap-2 text-white/80 text-sm mb-6">
            <Link href="/" className="hover:text-white transition-colors">
              الرئيسية
            </Link>
            <ArrowRight size={14} className="rotate-180" />
            {category && (
              <>
                <span>{category.title}</span>
                <ArrowRight size={14} className="rotate-180" />
              </>
            )}
            <span className="text-white font-medium">{subject.title}</span>
          </nav>

          {/* Subject Title */}
          <div className="flex items-center gap-4 mb-6">
            <div
              className="w-16 h-16 rounded-2xl flex items-center justify-center"
              style={{ backgroundColor: "#ffffff20" }}
            >
              {(() => {
                const Icon = getSubjectIcon(subject.icon);
                return <Icon size={32} color="white" />;
              })()}
            </div>
            <div>
              <h1 className="text-2xl sm:text-3xl font-extrabold text-white">
                {subject.title}
              </h1>
              <p className="text-white/80 text-sm mt-1">
                جميع مصادر المادة في مكان واحد
              </p>
            </div>
          </div>

          {/* Quick Stats */}
          <div className="grid grid-cols-4 gap-2">
            {quickStats.map(({ icon: Icon, label, count }) => (
              <div
                key={label}
                className="bg-white/15 backdrop-blur-sm rounded-xl p-3 text-center"
              >
                <div className="text-xl font-extrabold text-white">{count}</div>
                <div className="text-white/80 text-xs mt-0.5 flex items-center justify-center gap-1">
                  <Icon size={10} />
                  {label}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Resource Tabs */}
      <div className="max-w-4xl mx-auto px-4 py-8">
        <Suspense fallback={null}>
          <ResourceTabs
            resources={subject.resources}
            subjectId={subject.id}
            subjectTitle={subject.title}
          />
        </Suspense>
      </div>

      <Footer />
    </main>
  );
}
