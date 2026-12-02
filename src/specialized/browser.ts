import type { specializedProfile as nodeProfile } from './profile.js';

/**
 * Finish the browser execution after the shared DuckDB stages have produced their results.
 * The Node stage loads filesystem and statistical modules that the browser bundle cannot run.
 */
export const specializedProfile: typeof nodeProfile = async () => [];
