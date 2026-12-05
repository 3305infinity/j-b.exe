import { Suspense } from "react";
import type { Metadata } from "next";

import { ExploreClient, ExploreSkeleton } from "@/components/explore/explore-client";

export const metadata: Metadata = {
  title: "Discover — J*B Finder",
  description:
    "Search internships, jobs, hackathons, competitions, scholarships and research opportunities.",
};

export default function ExplorePage() {
  // useSearchParams needs a Suspense boundary: filter state lives in the URL.
  return (
    <Suspense fallback={<ExploreSkeleton />}>
      <ExploreClient />
    </Suspense>
  );
}
