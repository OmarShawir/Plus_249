import {
  BookOpen,
  BookText,
  Languages,
  Moon,
  Atom,
  FlaskConical,
  Dna,
  Sigma,
  Wrench,
  Monitor,
  Calculator,
  Globe,
  Landmark,
  MessageSquare,
  Palette,
  Star,
} from "lucide-react";
import type { LucideProps } from "lucide-react";
import type { ComponentType } from "react";

export const subjectIconMap: Record<string, ComponentType<LucideProps>> = {
  BookText,
  Languages,
  Moon,
  Atom,
  FlaskConical,
  Dna,
  Sigma,
  Wrench,
  Monitor,
  Calculator,
  Globe,
  Landmark,
  MessageSquare,
  Palette,
  Star,
};

export function getSubjectIcon(name: string): ComponentType<LucideProps> {
  return subjectIconMap[name] ?? BookOpen;
}
