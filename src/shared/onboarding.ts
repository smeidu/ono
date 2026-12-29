import { t as uiText } from "./i18n";
import type { NavigationPreferences } from "./contracts";

export type OnboardingStatus = "pending" | "completed" | "skipped";
// Missing metadata belongs to an existing installation, never a new first run.
export function onboardingStatus(value: unknown): OnboardingStatus {
  return value === "pending" || value === "skipped" ? value : "completed";
}
export const TOUR_STEPS = [
  {
    id: "workspaces",
    title: uiText("Your work has a place."),
    copy: uiText(
      "A trip, a research question or a big idea. Give each one its own project.",
    ),
    duration: 6500,
  },
  {
    id: "modes",
    title: uiText("Your desktop. Your way in."),
    copy: uiText(
      "Tabs, Sidebar, Canvas or Hands-free. Four ways into the same projects.",
    ),
    duration: 8000,
  },
  {
    id: "views",
    title: uiText("Find your kind of focus."),
    copy: uiText(
      "Follow an endless stripe. Focus one window. Or step back to see them all.",
    ),
    duration: 7500,
  },
  {
    id: "companions",
    title: uiText("An agent. Your files. Right here."),
    copy: uiText(
      "Every project has its own Project Agent and file browser. Keep the conversation and the work together.",
    ),
    duration: 6500,
  },
  {
    id: "fullscreen",
    title: uiText("Make yourself at home."),
    copy: uiText(
      "Go full screen on your Mac. Your work fills the display; time and battery stay in reach.",
    ),
    duration: 6500,
  },
] as const;
export type TourChapter = (typeof TOUR_STEPS)[number]["id"];
export const TOUR_DURATION = TOUR_STEPS.reduce(
  (sum, chapter) => sum + chapter.duration,
  0,
);
export const TOUR_MODES: {
  id: NavigationPreferences["navigationMode"];
  label: string;
  description: string;
  preview?: boolean;
}[] = [
  {
    id: "workspace",
    label: uiText("Tabs"),
    description: uiText("A familiar row. An endless stripe."),
  },
  {
    id: "sidebar",
    label: uiText("Sidebar"),
    description: uiText("Projects and windows, down the side."),
  },
  {
    id: "canvas",
    label: uiText("Canvas"),
    description: uiText("A spatial place for your ideas."),
    preview: true,
  },
  {
    id: "handsFree",
    label: uiText("Hands-free"),
    description: uiText("Voice and optional hand gestures."),
    preview: true,
  },
];
