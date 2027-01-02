/**
 * A second report of the same thing while the first is still open.
 *
 * POST /moderation/report keeps ONE open report per person and subject. The new
 * words used to be dropped, behind the answer "our team will review this". They
 * are added to the open report instead; what was written first stays first.
 */
export interface OpenReport { id: string; category?: string | null; details?: string | null; image_url?: string | null }

/** Above this the new words go into a report of their own: the old text is part of the write's condition, and so of its address. */
const MAX_JOINED = 2_000;

/**
 * True when the open report now says everything the person sent, or said it
 * already. False when it does not: the caller then files a new report, so that
 * the words are never lost.
 */
export async function addToOpenReport(
  sc: any, log: any, first: OpenReport,
  sent: { category: string; details?: string | null; imageUrl?: string | null },
  now: Date = new Date(),
): Promise<boolean> {
  const words = sent.details?.trim() ?? "";
  let open: OpenReport | null = first;
  for (let attempt = 0; attempt < 2 && open; attempt++) {
    const old = open.details ?? "";
    const newWords = words !== "" && !old.includes(words);
    const newCategory = open.category != null && sent.category !== open.category && !old.includes(`(${sent.category})`);
    const newPhoto = !!sent.imageUrl && sent.imageUrl !== open.image_url && !old.includes(sent.imageUrl);
    if (!newWords && !newCategory && !newPhoto) return true;
    const addition = [
      `[Added ${now.toISOString().slice(0, 16).replace("T", " ")} UTC]${newCategory ? ` (${sent.category})` : ""}`,
      ...(newWords ? [words] : []),
      ...(newPhoto && open.image_url ? [`Photo: ${sent.imageUrl}`] : []),
    ].join("\n");
    const details = old ? `${old}\n\n${addition}` : addition;
    if (old.length > MAX_JOINED) return false;

    // Conditional on the text just read, so that two reports at once cannot overwrite each other.
    let write = sc.from("moderation_reports")
      .update({ details, ...(newPhoto && !open.image_url ? { image_url: sent.imageUrl } : {}) })
      .eq("id", open.id).eq("status", "open");
    write = open.details == null ? write.is("details", null) : write.eq("details", open.details);
    const { data, error } = await write.select("id");
    if (error) {
      log?.error?.({ err: error, reportId: open.id }, "moderation report: the new words could not be added to the open report — a new report is filed instead");
      return false;
    }
    if (Array.isArray(data) && data.length > 0) return true;

    const again: { data: OpenReport | null; error: unknown } = await sc.from("moderation_reports")
      .select("id, category, details, image_url").eq("id", open.id).eq("status", "open").maybeSingle();
    if (again.error) {
      log?.error?.({ err: again.error, reportId: open.id }, "moderation report: the open report could not be read again — a new report is filed instead");
      return false;
    }
    open = again.data; // null: a moderator closed it in the meantime
  }
  return false;
}
