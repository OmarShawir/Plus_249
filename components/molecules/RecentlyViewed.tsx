"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Clock } from "lucide-react";
import { getSubjectIcon } from "@/lib/subjectIcons";

type ViewedItem = {
  id: string;
  title: string;
  icon: string;
  viewedAt: number;
};

export function addToRecentlyViewed(id: string, title: string, icon: string) {
  try {
    const stored = localStorage.getItem("recently_viewed");
    let items: ViewedItem[] = stored ? JSON.parse(stored) : [];
    // Remove if exists
    items = items.filter((i) => i.id !== id);
    // Add to front
    items.unshift({ id, title, icon, viewedAt: Date.now() });
    // Keep last 6
    items = items.slice(0, 6);
    localStorage.setItem("recently_viewed", JSON.stringify(items));
  } catch {}
}

export default function RecentlyViewed() {
  const [items, setItems] = useState<ViewedItem[]>([]);

  useEffect(() => {
    try {
      const stored = localStorage.getItem("recently_viewed");
      if (stored) setItems(JSON.parse(stored));
    } catch {}
  }, []);

  if (items.length === 0) return null;

  return (
    <section className="max-w-6xl mx-auto px-4 py-6">
      <div className="flex items-center gap-2 mb-4">
        <Clock size={18} style={{ color: "#007EA7" }} />
        <h2
          className="font-bold text-base"
          style={{ color: "var(--text-primary)" }}
        >
          شاهدت مؤخراً
        </h2>
      </div>
      <div className="flex flex-wrap gap-2">
        {items.map((item) => (
          <Link
            key={item.id}
            href={`/${item.id}`}
            className="flex items-center gap-2 px-4 py-2 rounded-xl border text-sm font-medium transition-colors hover:border-[#007EA7]"
            style={{
              backgroundColor: "var(--bg-card)",
              borderColor: "var(--border)",
              color: "var(--text-secondary)",
            }}
          >
            {(() => {
              const Icon = getSubjectIcon(item.icon);
              return <Icon size={14} color="#007EA7" />;
            })()}
            {item.title}
          </Link>
        ))}
      </div>
    </section>
  );
}
