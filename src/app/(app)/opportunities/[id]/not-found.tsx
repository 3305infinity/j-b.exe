import Link from "next/link";
import { SearchX } from "lucide-react";

import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/surface";

export default function OpportunityNotFound() {
  return (
    <EmptyState
      icon={SearchX}
      title="That opportunity isn't in the catalog"
      description="The listing may have been removed at the source, or the link is stale."
      action={
        <Button asChild>
          <Link href="/explore">Back to Discover</Link>
        </Button>
      }
    />
  );
}
