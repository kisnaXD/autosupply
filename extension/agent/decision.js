import { ExecutionMode } from "./types.js";

// export function decideExecution(constraints) {
//   if (constraints.cloudflare) return ExecutionMode.EXTENSION;
//   if (constraints.hasAddToCart) return ExecutionMode.PLAYWRIGHT;
//   return ExecutionMode.MANUAL;
// }

export function decideExecution(constraints) {
  // if (constraints.cloudflare) return "EXTENSION";
  // if (constraints.hasAddToCart) return "PLAYWRIGHT";
  // return "MANUAL";
  return "EXTENSION";
}
