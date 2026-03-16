"use client";

import { useState, useEffect, useRef } from "react";
import Image from "next/image";
import { Search, Sun, Moon, X, BookOpen, Clock } from "lucide-react";
import { useTheme } from "@/components/atoms/ThemeProvider";
import Link from "next/link";
import { useRouter } from "next/navigation";
import Fuse from "fuse.js";
import data from "@/lib/data.json";
import { getSubjectIcon } from "@/lib/subjectIcons";

type SearchResult = {
  id: string;
  title: string;
  type: "subject" | "book" | "exam";
  subjectId: string;
  subjectTitle: string;
  subjectIcon: string;
  tab: string;
};

const allItems: SearchResult[] = [
  ...Object.values(data.subjects).map((s) => ({
    id: `subject-${s.id}`,
    title: s.title,
    type: "subject" as const,
    subjectId: s.id,
    subjectTitle: s.title,
    subjectIcon: s.icon,
    tab: "books",
  })),
  ...Object.values(data.subjects).flatMap((s) =>
    s.resources.books.map((b) => ({
      id: `book-${s.id}-${b.id}`,
      title: b.title,
      type: "book" as const,
      subjectId: s.id,
      subjectTitle: s.title,
      subjectIcon: s.icon,
      tab: "books",
    })),
  ),
  ...Object.values(data.subjects).flatMap((s) =>
    s.resources.exams.map((e) => ({
      id: `exam-${s.id}-${e.id}`,
      title: e.title,
      type: "exam" as const,
      subjectId: s.id,
      subjectTitle: s.title,
      subjectIcon: s.icon,
      tab: "exams",
    })),
  ),
];

const fuse = new Fuse(allItems, {
  keys: ["title", "subjectTitle"],
  threshold: 0.4,
});

export default function Navbar() {
  const { theme, toggleTheme } = useTheme();
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const searchRef = useRef<HTMLDivElement>(null);
  const router = useRouter();

  useEffect(() => {
    if (searchQuery.trim()) {
      const results = fuse.search(searchQuery).map((r) => r.item);
      setSearchResults(results);
    } else {
      setSearchResults([]);
    }
  }, [searchQuery]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (searchRef.current && !searchRef.current.contains(e.target as Node)) {
        setIsSearchOpen(false);
        setSearchQuery("");
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  return (
    <nav
      className="fixed top-0 left-0 right-0 z-50 border-b"
      style={{
        backgroundColor: "var(--bg-card)",
        borderColor: "var(--border)",
        backdropFilter: "blur(12px)",
        WebkitBackdropFilter: "blur(12px)",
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
          <span
            className="font-bold text-base hidden sm:block"
            style={{ color: "var(--text-primary)" }}
          >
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
                setSearchQuery(e.target.value);
                setIsSearchOpen(true);
              }}
              className="w-full pr-10 pl-4 py-2 text-sm rounded-xl border focus:outline-none focus:ring-2 focus:ring-brand-500"
              style={{
                backgroundColor: "var(--bg-secondary)",
                borderColor: "var(--border)",
                color: "var(--text-primary)",
              }}
            />
            {searchQuery && (
              <button
                onClick={() => {
                  setSearchQuery("");
                  setIsSearchOpen(false);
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
                backgroundColor: "var(--bg-card)",
                borderColor: "var(--border)",
              }}
            >
              {searchResults.map((result) => {
                const SubjectIcon = getSubjectIcon(result.subjectIcon);
                const TypeIcon =
                  result.type === "exam"
                    ? Clock
                    : result.type === "book"
                      ? BookOpen
                      : null;
                return (
                  <button
                    key={result.id}
                    onClick={() => {
                      const url =
                        result.type === "subject"
                          ? `/${result.subjectId}`
                          : `/${result.subjectId}?tab=${result.tab}`;
                      router.push(url);
                      setIsSearchOpen(false);
                      setSearchQuery("");
                    }}
                    className="w-full flex items-center gap-3 px-4 py-3 text-sm hover:bg-brand-50 dark:hover:bg-brand-950 transition-colors text-right"
                    style={{ color: "var(--text-primary)" }}
                  >
                    <SubjectIcon
                      size={18}
                      color="#007EA7"
                      className="shrink-0"
                    />
                    <div className="flex-1 min-w-0 text-right">
                      <div className="font-medium truncate">{result.title}</div>
                      {result.type !== "subject" && (
                        <div
                          className="text-xs flex items-center gap-1 mt-0.5"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {TypeIcon && <TypeIcon size={10} />}
                          {result.type === "book" ? "كتاب" : "امتحان"} •{" "}
                          {result.subjectTitle}
                        </div>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Theme Toggle */}
        <button
          onClick={toggleTheme}
          className="p-2 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors shrink-0"
          aria-label="تبديل الوضع"
        >
          {theme === "light" ? (
            <Moon size={18} style={{ color: "var(--text-secondary)" }} />
          ) : (
            <Sun size={18} style={{ color: "var(--text-secondary)" }} />
          )}
        </button>
      </div>
    </nav>
  );
}
