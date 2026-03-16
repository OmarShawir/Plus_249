"use client";

import { useState, useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { BookOpen, FileText, Clock, Video } from "lucide-react";
import DownloadButton, { ViewButton } from "@/components/atoms/DownloadButton";
import VideoCard from "@/components/atoms/VideoCard";

type Resource = {
  id: string;
  title: string;
  subtitle?: string;
  url: string;
  type: string;
  duration?: string;
  lastUpdated?: string;
  // hasAnswers flag removed, no longer used
};

type ResourcesData = {
  books: Resource[];
  worksheets: Resource[];
  exams: Resource[];
  videos: Resource[];
};

const UNIFIED_COLOR = "#007EA7";

const TABS = [
  { id: "books", label: "الكتاب المدرسي", icon: BookOpen },
  { id: "worksheets", label: "أوراق العمل", icon: FileText },
  { id: "exams", label: "الامتحانات السابقة", icon: Clock },
  { id: "videos", label: "فيديوهات الشرح", icon: Video },
] as const;

type TabId = (typeof TABS)[number]["id"];

export default function ResourceTabs({
  resources,
}: {
  resources: ResourcesData;
}) {
  const searchParams = useSearchParams();
  const tabParam = searchParams.get("tab") as TabId | null;
  const [activeTab, setActiveTab] = useState<TabId>(
    tabParam && TABS.some((t) => t.id === tabParam) ? tabParam : "books",
  );

  useEffect(() => {
    if (tabParam && TABS.some((t) => t.id === tabParam)) {
      setActiveTab(tabParam);
    }
  }, [tabParam]);

  const current = resources[activeTab];
  const activeTabData = TABS.find((t) => t.id === activeTab)!;

  return (
    <div>
      {/* Tab Bar */}
      <div
        className="flex overflow-x-auto border-b scrollbar-hide gap-1 pb-0"
        style={{ borderColor: "var(--border)" }}
      >
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          const count = resources[tab.id].length;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`flex items-center gap-2 px-4 py-3 text-sm font-medium whitespace-nowrap border-b-2 transition-all ${
                isActive ? "border-current" : "border-transparent"
              }`}
              style={{
                color: isActive ? UNIFIED_COLOR : "var(--text-muted)",
                borderBottomColor: isActive ? UNIFIED_COLOR : "transparent",
              }}
            >
              <Icon size={15} />
              {tab.label}
              <span
                className="text-xs rounded-full px-1.5 py-0.5"
                style={{
                  backgroundColor: isActive
                    ? UNIFIED_COLOR + "20"
                    : "var(--bg-secondary)",
                  color: isActive ? UNIFIED_COLOR : "var(--text-muted)",
                }}
              >
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      <div className="pt-6 animate-fade-in" key={activeTab}>
        {activeTab === "videos" ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {current.map((resource) => (
              <VideoCard
                key={resource.id}
                videoId={resource.url}
                title={resource.title}
                duration={resource.duration}
              />
            ))}
          </div>
        ) : (
          <div className="space-y-3">
            {activeTab === "books" && current.length > 0 && (
              <div
                className="p-3 rounded-lg text-xs mb-4"
                style={{
                  backgroundColor: UNIFIED_COLOR + "15",
                  color: UNIFIED_COLOR,
                }}
              >
                💡 تجمع الكتب الرسمية المعتمدة من وزارة التربية السودانية
              </div>
            )}
            {current.map((resource) => (
              <ResourceItem
                key={resource.id}
                resource={resource}
                color={UNIFIED_COLOR}
              />
            ))}
          </div>
        )}

        {current.length === 0 && (
          <div
            className="text-center py-12"
            style={{ color: "var(--text-muted)" }}
          >
            <div className="text-4xl mb-3">📂</div>
            <p>لا يوجد محتوى متاح حتى الآن</p>
            <p className="text-sm mt-1">سيتم إضافته قريباً إن شاء الله</p>
          </div>
        )}
      </div>
    </div>
  );
}

function ResourceItem({
  resource,
  color,
}: {
  resource: Resource;
  color: string;
}) {
  return (
    <div
      className="flex items-center justify-between p-4 rounded-xl border gap-4 group hover:border-current transition-colors"
      style={{
        backgroundColor: "var(--bg-card)",
        borderColor: "var(--border)",
      }}
    >
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <p
            className="font-semibold text-sm truncate"
            style={{ color: "var(--text-primary)" }}
          >
            {resource.title}
          </p>
        </div>
        {resource.subtitle && (
          <p
            className="text-xs mt-0.5 truncate"
            style={{ color: "var(--text-muted)" }}
          >
            {resource.subtitle}
          </p>
        )}
        {resource.lastUpdated && (
          <p className="text-xs mt-1" style={{ color: "var(--text-muted)" }}>
            آخر تحديث: {resource.lastUpdated}
          </p>
        )}
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <ViewButton url={resource.url} color={color} />
        <DownloadButton
          url={resource.url}
          title={resource.title}
          color={color}
        />
      </div>
    </div>
  );
}
