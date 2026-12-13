import type { Metadata } from "next";
import { CONTENT } from "../../content";
import { Site } from "../../site";

export const metadata: Metadata = {
  title: CONTENT.en.title,
  description: CONTENT.en.description,
  alternates: { canonical: "/en", languages: { "fr-CA": "/", "en-CA": "/en" } },
};

export default function English() {
  return <Site t={CONTENT.en} />;
}
