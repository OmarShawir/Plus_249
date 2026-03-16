import Link from "next/link";
import { BookOpen, FileText, Clock, Video, ChevronLeft } from "lucide-react";
import { getSubjectIcon } from "@/lib/subjectIcons";

type Subject = {
  id: string;
  title: string;
  icon: string;
  color: string;
  resources: {
    books: any[];
    worksheets: any[];
    exams: any[];
    videos: any[];
  };
};

export default function SubjectCard({
  subject,
  index,
}: {
  subject: Subject;
  index: number;
}) {
  const { books, worksheets, exams, videos } = subject.resources;
  const staggerClass = `stagger-${Math.min(index + 1, 6)}`;
  const SubjectIcon = getSubjectIcon(subject.icon);

  return (
    <Link href={`/${subject.id}`}>
      <div
        className={`subject-card rounded-2xl border p-5 cursor-pointer animate-slide-up ${staggerClass} group hover:-translate-y-1 hover:shadow-lg transition-all duration-300`}
        style={{
          backgroundColor: "var(--bg-card)",
          borderColor: "var(--border)",
          boxShadow: "0 1px 3px rgba(0,0,0,0.05)",
        }}
      >
        {/* Header */}
        <div className="flex items-start justify-between mb-4">
          <div className="flex items-center gap-3">
            <div
              className="w-12 h-12 rounded-xl flex items-center justify-center"
              style={{ backgroundColor: `${subject.color}20` }}
            >
              <SubjectIcon size={24} color={subject.color} />
            </div>
            <h3
              className="font-bold text-base"
              style={{ color: "var(--text-primary)" }}
            >
              {subject.title}
            </h3>
          </div>
          <ChevronLeft
            size={18}
            className="transition-colors mt-1 group-hover:opacity-80"
            style={{ color: "var(--text-muted)" }}
          />
        </div>

        {/* Resource Summary */}
        <div className="space-y-2">
          <ResourceRow
            icon={<BookOpen size={13} />}
            label="الكتاب الرسمي"
            count={books.length}
            color="#007EA7"
          />
          <ResourceRow
            icon={<FileText size={13} />}
            label="ورقة عمل"
            count={worksheets.length}
            color="#007EA7"
          />
          <ResourceRow
            icon={<Clock size={13} />}
            label="امتحان سابق"
            count={exams.length}
            color="#007EA7"
          />
          <ResourceRow
            icon={<Video size={13} />}
            label="فيديو تعليمي"
            count={videos.length}
            color="#007EA7"
          />
        </div>

        {/* CTA */}
        <button
          className="mt-4 w-full py-2.5 rounded-xl text-sm font-semibold text-white transition-transform transition-opacity hover:opacity-90 active:scale-95"
          style={{ backgroundColor: "#007EA7" }}
        >
          ابدأ المذاكرة
        </button>
      </div>
    </Link>
  );
}

function ResourceRow({
  icon,
  label,
  count,
  color,
}: {
  icon: React.ReactNode;
  label: string;
  count: number;
  color: string;
}) {
  return (
    <div className="flex items-center justify-between text-sm">
      <div className="flex items-center gap-1.5" style={{ color }}>
        {icon}
        <span style={{ color: "var(--text-secondary)" }}>{label}</span>
      </div>
      <span className="font-semibold text-xs" style={{ color }}>
        {count}
      </span>
    </div>
  );
}
