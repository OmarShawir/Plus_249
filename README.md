# +249 | منصة الشهادة السودانية

> كل مواد الشهادة السودانية في مكان واحد — مجاني 100% • بدون إعلانات • بدون تسجيل

---

## 🚀 Quick Start

```bash
# Install dependencies
npm install

# Run development server
npm run dev

# Build for production
npm run build

# Start production server
npm start
```

Visit `http://localhost:3000`

---

## 📁 Project Structure

> **Note:** `SubjectCard` now includes a floating share button below the link, and cards/buttons feature smooth Tailwind micro‑interactions.

```
plus249/
├── app/
│   ├── layout.tsx              # Root layout with RTL + PWA meta
│   ├── page.tsx                # Home page (all subjects)
│   ├── globals.css             # Theme variables + global styles
│   └── [subjectId]/
│       └── page.tsx            # Dynamic subject page (SSG)
│
├── components/
│   ├── atoms/
│   │   ├── ThemeProvider.tsx   # Dark/Light mode context
│   │   ├── DownloadButton.tsx  # PDF download with loading state
│   │   ├── VideoCard.tsx       # Lite YouTube embed
│   │   └── RecentlyViewedTracker.tsx
│   │
│   ├── molecules/
│   │   ├── SubjectCard.tsx     # Subject preview card
│   │   ├── ResourceTabs.tsx    # Tabbed resource viewer
│   │   └── RecentlyViewed.tsx  # localStorage-powered history
│   │
│   └── organisms/
│       ├── Navbar.tsx          # Fixed nav with Fuse.js search
│       ├── HeroSection.tsx     # Hero + stats banner
│       └── Footer.tsx
│
├── lib/
│   └── data.json               # ⭐ Central data source (edit this!)
│
├── public/
│   └── manifest.json           # PWA manifest
│
├── next.config.js              # Next.js + PWA config
├── tailwind.config.ts
└── tsconfig.json
```

---

## 📊 Data Schema (`lib/data.json`)

### Adding a New Subject

```json
"subjects": {
  "your-subject-id": {
    "id": "your-subject-id",
    "title": "اسم المادة",
    "icon": "📚",
    "color": "#007EA7",
    "resources": {
      "books": [
        {
          "id": "b1",
          "title": "عنوان الكتاب",
          "subtitle": "وصف اختياري",
          "url": "GOOGLE_DRIVE_FILE_ID",
          "type": "pdf",
          "size": "12.5 MB",
          "lastUpdated": "2024-01-15"
        }
      ],
      "worksheets": [],
      "exams": [
        {
          "id": "e1",
          "title": "امتحان 2024",
          "url": "GOOGLE_DRIVE_FILE_ID",
          "type": "pdf"
        }
      ],
      "videos": []
        {
          "id": "v1",
          "title": "عنوان الفيديو",
          "url": "YOUTUBE_VIDEO_ID",
          "type": "youtube",
          "duration": "45:30"
        }
      ]
    }
  }
}
```

### Adding to a Category

```json
"categories": [
  {
    "id": "core",
    "title": "المواد الأساسية",
    "subjects": ["arabic-lit", "your-subject-id"]  // Add here
  }
]
```

---

## 🔗 Google Drive URL Formats

**Get File ID from Share Link:**

```
https://drive.google.com/file/d/[FILE_ID]/view
                                  ↑ This is the ID
```

**Download URL (auto-generated):**

```
https://drive.google.com/uc?export=download&id=FILE_ID
```

**Preview URL (auto-generated):**

```
https://drive.google.com/file/d/FILE_ID/preview
```

---

## ✨ Features

| Feature               | Implementation                                            |
| --------------------- | --------------------------------------------------------- |
| 🌙 Dark/Light Mode    | `localStorage` + CSS variables + `class` strategy         |
| 🔍 Search             | Fuse.js fuzzy search across all subject titles            |
| 📱 PWA / Offline      | `next-pwa` with Service Worker + Cache-First strategy     |
| ⚡ SSG                | `generateStaticParams()` pre-renders all 17 subject pages |
| 🕐 Recently Viewed    | `localStorage` array, last 6 subjects                     |
| 🎬 Lite Video Embed   | Click-to-load YouTube (saves bandwidth)                   |
| 🎯 Micro‑interactions | Tailwind-only hover/active feedback on cards & buttons    |
| 🔗 Share Button       | Native share API with clipboard fallback                  |
| ♿ Accessibility      | ARIA labels, focus rings, semantic HTML                   |
| 🌐 RTL                | Full RTL with `html dir="rtl"` + Arabic fonts             |

---

## 🎨 Customization

### Colors

Edit CSS variables in `app/globals.css`:

```css
:root {
  --bg-primary: #ffffff; /* Light mode background */
  --brand: #007ea7; /* Primary brand color */
}
.dark {
  --bg-primary: #0a0f1e; /* Dark mode background */
  --brand: #14b8a6;
}
```

### Fonts

Currently using **Alexandria** + **Tajawal** (Google Fonts). Change in `app/layout.tsx`.

---

## 📦 Dependencies

```json
{
  "next": "14.2.0",
  "react": "^18",
  "lucide-react": "^0.378.0",
  "fuse.js": "^7.0.0",
  "next-pwa": "^5.6.0"
}
```

---

## 🚢 Deployment

**Vercel (Recommended):**

```bash
npm i -g vercel
vercel --prod
```

**Static Export (for CDN/Github Pages):**

```js
// next.config.js
const nextConfig = {
  output: "export",
  // ...
};
```

---

## 📈 Performance Tips

1. **Keep `data.json` lean** — only include URLs, not file contents
2. **Use Google Drive direct links** for PDFs (Cache-First in SW)
3. **All pages are SSG** — zero server runtime cost
4. **Lite YouTube embed** — thumbnails load instead of full player
5. **Arabic fonts preloaded** in `<head>` to prevent FOIT

---

## 📞 Support

تم التطوير بـ ❤️ لطلاب السودان
