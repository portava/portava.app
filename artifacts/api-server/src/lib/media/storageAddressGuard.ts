/**
 * storageAddressGuard: the service client uses a storage path only when it names
 * exactly one file.
 *
 * Every file read, signature and copy of this API goes through the one service
 * client (lib/supabase.ts), whose key opens every file. Whoever asks for a path
 * has decided about that path, so the request must be for that file and no other
 * (lib/mediaUrl.ts isExactObjectPath says when it is). Saving a reference applies
 * the same rule, but a row can be older than the rule, or written directly. So
 * it is asked again here, at the last step before the request, for every caller
 * at once. Nothing is sent for a path that fails: the caller gets the `{ error }`
 * it already handles.
 *
 * Keep it even when every route checks. `post_media` is not written by this
 * server alone: signed-in people hold INSERT and UPDATE on storage_bucket,
 * storage_path and public_url of rows on their own posts, and the row rule does
 * not apply isExactObjectPath.
 *
 * Three calls differ, because of how they reach Storage:
 *   - `remove` and `list` are passed on. They send the names in the body of the
 *     request, where no web address rule touches them, so they can only mean the
 *     name they carry. Account deletion and the cleanup jobs need that: one odd
 *     name in a row must not keep the rest of a person's files in place.
 *   - `info` is asked, and its answer counts only when it is about this very
 *     name. The purge uses it to learn that a name is absent.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { isExactObjectPath } from "../mediaUrl.js";

type Bucket = Record<string, (...args: any[]) => any>;

const refusal = () => Object.assign(new Error("The storage path does not name exactly one file"), { name: "StorageApiError", status: 400, statusCode: "InvalidKey" });
const refused = () => ({ data: null, error: refusal() });

/** The calls whose path becomes part of a web address, or that copy a file. The numbers are the arguments that are paths. */
const PATH_ARGUMENTS: Record<string, number[]> = {
  upload: [0], uploadToSignedUrl: [0], update: [0], createSignedUploadUrl: [0], createSignedUrl: [0], move: [0, 1], copy: [0, 1],
};

function guardBucket(bucket: string, api: Bucket): Bucket {
  const exact = (path: unknown) => isExactObjectPath(bucket, path);
  const call = (name: string) => api[name]!.bind(api);
  const own: Bucket = {};
  for (const [name, at] of Object.entries(PATH_ARGUMENTS)) {
    const original = call(name);
    own[name] = async (...args) => (at.every((i) => exact(args[i])) ? original(...args) : refused());
  }
  const [download, signMany, info, exists] = [call("download"), call("createSignedUrls"), call("info"), call("exists")];
  own.download = (path, ...rest) => exact(path) ? download(path, ...rest)
    : Object.assign(Promise.resolve(refused()), { asStream: () => Promise.resolve(refused()) });
  own.createSignedUrls = async (paths: string[], ...rest) => {
    const good = paths.filter(exact);
    const answer = good.length ? await signMany(good, ...rest) : { data: [], error: null };
    if (answer.error || good.length === paths.length) return answer;
    const signed = new Map((answer.data as Array<{ path: string | null }>).map((entry) => [entry.path, entry]));
    return { data: paths.map((path) => signed.get(path) ?? { path, signedUrl: null, error: refusal().message }), error: null };
  };
  own.info = async (path) => {
    const answer = await info(path);
    return exact(path) || !answer.data || answer.data.name === path ? answer : refused();
  };
  own.exists = async (path) => (exact(path) ? exists(path) : { data: false, error: refusal() });
  return Object.assign(api, own);
}

/** Applies the rule to every `client.storage.from(bucket)` from now on. Returns the same client. */
export function guardStorageAddresses<Client extends Pick<SupabaseClient, "storage">>(client: Client): Client {
  const storage = client.storage as unknown as { from(bucket: string): Bucket };
  const from = storage.from.bind(storage);
  storage.from = (bucket) => guardBucket(bucket, from(bucket));
  return client;
}
