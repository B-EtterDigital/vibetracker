// Tells "the visibility store is not installed" apart from "it is installed and failed".
//
// Not installed: the API does not know the function (PostgREST PGRST202, Postgres 42883). Nobody
// can have saved a choice yet, so the documented defaults are the truth. Any other error means
// saved choices may exist that could not be read, and the caller hides rather than assumes one.
export function storeFunctionMissing(error: { code?: string | null; message?: string | null }): boolean {
  if (error.code === "PGRST202" || error.code === "42883") return true;
  return /could not find the function|function \S+ does not exist/i.test(error.message ?? "");
}
