/**
 * Centralized release configuration for the What's New tour.
 *
 * For a future release: update this object and provide new image assets under
 * public/tour/. Slides, copy, composition frames and destinations are fully
 * data-driven — the tour component itself is release-agnostic. Acknowledgement
 * is keyed by `version`, so a new version automatically re-announces to every
 * Team Leader who has not yet seen it.
 */

export interface ReleaseFrame {
  /** image under /public/tour */
  src: string;
  alt: string;
  /** composition position in percent of the visual area */
  x: number;
  y: number;
  /** frame width in percent of the visual area */
  w: number;
  /** optional subtle caption pill naming the visible control/surface */
  caption?: string;
  /** marks HYROX-specific visuals */
  hyroxTag?: boolean;
  /** draw attention with a soft ring around the frame */
  ring?: boolean;
}

export interface ReleaseSlide {
  id: string;
  headline: string;
  description: string;
  /** short supporting lines rendered as compact chips — keep to 0-4 */
  points?: string[];
  /** extra clarification rendered as a footnote line */
  footnote?: string;
  frames: ReleaseFrame[];
  primaryAction?: { label: string; kind: "next" | "tutorial" | "close" };
  secondaryAction?: { label: string; kind: "skip" | "close" };
}

export interface ReleaseConfig {
  version: string;
  date: string;
  title: string;
  tutorialHref: string;
  slides: ReleaseSlide[];
}

export const CURRENT_RELEASE: ReleaseConfig = {
  version: "v2.2027.01",
  date: "2026-12-20",
  title: "A better way to manage your events",
  tutorialHref: "/tutorial",
  slides: [
    {
      id: "welcome",
      headline: "Your next event, made easier.",
      description:
        "SGTool has been updated with smarter planning tools, better race-day workflows, and a faster, more reliable experience.",
      frames: [
        {
          src: "/tour/course-map.jpg",
          alt: "SGTool Course & Positions map with the GPX course and planned photographer positions",
          x: 0, y: 4, w: 76,
        },
        {
          src: "/tour/operations.jpg",
          alt: "SGTool Operations tab with schedule confirmations and position overview",
          x: 58, y: 34, w: 42,
          caption: "Race-day Operations",
        },
        {
          src: "/tour/readiness.jpg",
          alt: "SGTool event readiness panel with requirement checklist",
          x: 4, y: 58, w: 40,
          caption: "Event readiness",
        },
      ],
      primaryAction: { label: "See what's new", kind: "next" },
      secondaryAction: { label: "Skip tour", kind: "skip" },
    },
    {
      id: "event-management",
      headline: "Smarter event management",
      description:
        "Spend less time setting up events and more time preparing your team.",
      points: [
        "Automatic event status management",
        "Event Readiness indicators",
        "Duplicate previous events to accelerate preparation",
      ],
      frames: [
        {
          src: "/tour/readiness.jpg",
          alt: "Event readiness panel showing blocking and advisory requirements with automatic lifecycle mode",
          x: 0, y: 2, w: 72,
          caption: "Readiness requirements",
          ring: true,
        },
        {
          src: "/tour/duplicate-event.jpg",
          alt: "Duplicate event dialog copying briefing, roster, tactic and course sections into a new event",
          x: 52, y: 40, w: 48,
          caption: "Duplicate event",
        },
      ],
      primaryAction: { label: "Next", kind: "next" },
      secondaryAction: { label: "Skip tour", kind: "skip" },
    },
    {
      id: "tactic-planning",
      headline: "Better tactic planning",
      description:
        "Plan faster, reduce scheduling conflicts, and recover previous tactic versions when needed.",
      points: [
        "Tactic History and Restore",
        "Automatic assignment conflict detection",
        "HYROX Rotation Generator",
        "Daily Jumper Pool",
      ],
      footnote:
        "Generated rotations are recommendations — you review the preview and stay in full control of every assignment.",
      frames: [
        {
          src: "/tour/history-comparison.jpg",
          alt: "Tactic history drawer comparing a checkpoint with the current tactic and offering a restore preview",
          x: 0, y: 2, w: 66,
          caption: "Tactic history & restore",
        },
        {
          src: "/tour/rotation-review-modal.jpg",
          alt: "HYROX rotation generator preview showing current and generated assignments side by side before applying",
          x: 46, y: 38, w: 54,
          caption: "Rotation preview",
          hyroxTag: true,
        },
        {
          src: "/tour/hyrox-jumper-pool.jpg",
          alt: "HYROX daily jumper pool with conflict detection for jumper assignments",
          x: 4, y: 56, w: 32,
          hyroxTag: true,
        },
      ],
      primaryAction: { label: "Next", kind: "next" },
      secondaryAction: { label: "Skip tour", kind: "skip" },
    },
    {
      id: "race-day",
      headline: "Outdoor race-day operations",
      description:
        "Understand your planned coverage and received location reports without manually matching every submission.",
      points: [
        "Dedicated outdoor Operations tab",
        "Automatic GPX spot matching at assigned positions",
        "Hand-camera and LS location submissions",
        "GPX reports in Course & Positions",
      ],
      footnote:
        "One-shot reports only: submissions show where a photographer checked in — never continuous or live tracking.",
      frames: [
        {
          src: "/tour/operations.jpg",
          alt: "Operations tab position overview showing planned assignments alongside one-shot GPX reports",
          x: 0, y: 2, w: 74,
          caption: "Operations overview",
          ring: true,
        },
        {
          src: "/tour/course-map.jpg",
          alt: "Course & Positions map displaying hand-camera and LS fixes next to planned positions",
          x: 50, y: 44, w: 50,
          caption: "Reports on the map",
        },
      ],
      primaryAction: { label: "Next", kind: "next" },
      secondaryAction: { label: "Skip tour", kind: "skip" },
    },
    {
      id: "ready",
      headline: "You're ready for your next event.",
      description:
        "Explore the updated Tutorial for step-by-step instructions and examples of the new workflows.",
      points: [
        "Faster page navigation and data loading",
        "Improved autosave and collaboration reliability",
        "Better tactic recovery",
        "Updated visual Tutorial",
      ],
      frames: [
        {
          src: "/tour/event-new.jpg",
          alt: "SGTool event creation form as documented in the updated visual tutorial",
          x: 8, y: 8, w: 84,
          caption: "Documented step by step in the Tutorial",
        },
      ],
      primaryAction: { label: "Explore Tutorial", kind: "tutorial" },
      secondaryAction: { label: "Start using SGTool", kind: "close" },
    },
  ],
};
