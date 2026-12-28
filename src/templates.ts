// Message templates live at Meta, per business account: read live, never copied, so their
// review status is always current.
import { notFound } from "./errors.ts";
import { graph, refused, type Template } from "./graph.ts";
import { resolve } from "./numbers.ts";

function templateDTO({ name, language, status, category, components, rejected_reason }: Template) {
  const rejectedReason = rejected_reason && rejected_reason !== "NONE" ? rejected_reason : null;
  return { name, language, status, category, components, rejectedReason };
}

const accountOf = async (number: string | undefined) =>
  (await resolve(number, { connected: true })).wabaId;

export async function list(query: { number?: string; status?: string }) {
  const templates = await graph.templates(await accountOf(query.number)).catch(refused);
  return templates
    .filter((template) => !query.status || template.status === query.status)
    .map(templateDTO);
}

export async function get(query: { number?: string; name: string; language?: string }) {
  const templates = await graph.templates(await accountOf(query.number), query.name).catch(refused);
  // Meta's filter matches part of the name too.
  const found = templates.filter(
    (template) =>
      template.name === query.name && (!query.language || template.language === query.language),
  );
  if (found.length === 0) throw notFound();
  return found.map(templateDTO);
}

export async function create({
  number,
  ...template
}: {
  number?: string;
  name: string;
  language: string;
  category: "MARKETING" | "UTILITY" | "AUTHENTICATION";
  components: unknown[];
}) {
  return graph.createTemplate(await accountOf(number), template).catch(refused);
}

/** Deletes every language of the template. */
export async function remove(input: { number?: string; name: string }): Promise<void> {
  await graph.deleteTemplate(await accountOf(input.number), input.name).catch(refused);
}
