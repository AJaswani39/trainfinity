# Last-bus return planning

Final-bus guidance is provided by the existing full-service-day multimodal planner (`server/multimodal.ts` and `server/busWorker.ts`) and presented by `src/journeys/returnJourney.ts`.

The standalone `server/lastBusfinity.ts` helper was retired because no production code used it. Bus-only and rail-to-bus behavior, cancellations, transfer buffers, stale evidence, and final departure selection are covered by the return and bus planner regression suites. Run `npm run test:return` and `npm run test:bus`.
