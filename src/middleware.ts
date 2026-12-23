import { defineMiddleware } from "astro:middleware";

// Time until the response is ready to stream. Expose durations only, never paths or queries.
export const onRequest = defineMiddleware(async (_, next) => {
  const start = performance.now();
  const response = await next();
  if (response.ok) response.headers.append("Server-Timing", `lectern;dur=${(performance.now() - start).toFixed(1)}`);
  return response;
});
