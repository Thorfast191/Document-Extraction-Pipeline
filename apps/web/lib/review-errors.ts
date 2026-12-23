import type { ReviewFailure } from "@dep/review";
import { ApiError, notFound } from "./http";

/** Turns a refusal from the review package into an answer the user can act on. */
export function reviewError(failure: ReviewFailure): ApiError {
  switch (failure.kind) {
    case "NOT_FOUND":
      return notFound();
    case "NOT_IN_REVIEW":
      return new ApiError(409, "This invoice is not waiting for review. Reload the page to see its current state.");
    case "HAS_ISSUES":
      return new ApiError(409, "Some checks are still failing.", { needsAcknowledgement: true });
  }
}
