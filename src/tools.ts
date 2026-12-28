// The tools an agent sees over MCP. Refusals come back as tool errors in plain words the
// agent can act on, never as protocol failures.
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { Refusal } from "./errors.ts";
import { log } from "./log.ts";
import { mediaLink } from "./media.ts";
import * as messages from "./messages.ts";
import * as numbers from "./numbers.ts";
import * as templates from "./templates.ts";

const answer = (text: string, isError = false) => ({
  content: [{ type: "text" as const, text }],
  isError,
});

const number = z
  .string()
  .optional()
  .describe(
    "Which connected WhatsApp number to use, by id or phone number. Needed only when there is more than one: see list_numbers.",
  );
const contact = z
  .string()
  .min(6)
  .describe("The person's phone number in international format, e.g. +39 333 123 4567.");
const limit = (max: number, fallback: number) =>
  z.number().int().min(1).max(max).default(fallback).describe(`At most ${max}.`);
const before = z.iso
  .datetime({ offset: true })
  .optional()
  .describe("For the next page: the time of the oldest item already received.");

export function buildServer(): McpServer {
  const server = new McpServer(
    {
      name: "chatmcp",
      title: "Chatmcp",
      version: "1.0.0",
      websiteUrl: "https://chatmcp.dev",
    },
    {
      instructions:
        "WhatsApp Business through the official Cloud API, for the business that owns the number. " +
        "Free-form messages can be sent only within 24 hours of the customer's last message (see canReplyFreely); " +
        "after that only approved templates.",
    },
  );

  const tool = <Shape extends z.ZodRawShape>(
    name: string,
    config: {
      title: string;
      description: string;
      input: Shape;
      readOnly?: boolean;
      destructive?: boolean;
    },
    run: (input: z.infer<z.ZodObject<Shape>>) => Promise<unknown>,
  ) => {
    server.registerTool(
      name,
      {
        title: config.title,
        description: config.description,
        inputSchema: z.object(config.input),
        annotations: {
          title: config.title,
          readOnlyHint: config.readOnly ?? false,
          destructiveHint: config.destructive ?? false,
          openWorldHint: !config.readOnly,
        },
      },
      async (input: z.infer<z.ZodObject<Shape>>) => {
        try {
          return answer(JSON.stringify((await run(input)) ?? { ok: true }, null, 2));
        } catch (error) {
          if (error instanceof Refusal) return answer(error.message, true);
          log.error(`[mcp] ${name} failed`, error);
          return answer("Something went wrong on the chatmcp server: its logs say what.", true);
        }
      },
    );
  };

  tool(
    "list_numbers",
    {
      title: "List WhatsApp numbers",
      description:
        "The WhatsApp Business numbers on this server, and whether each is connected or why not.",
      input: {},
      readOnly: true,
    },
    () => numbers.list(),
  );

  tool(
    "list_conversations",
    {
      title: "List conversations",
      description:
        "Chats, most recent first, with the last message, unread count and whether a free-form reply is still allowed.",
      input: {
        number,
        unreadOnly: z.boolean().optional().describe("Only chats with unread messages."),
        search: z.string().optional().describe("Part of the contact's name or number."),
        before,
        limit: limit(100, 20),
      },
      readOnly: true,
    },
    (input) => messages.listChats(input),
  );

  tool(
    "read_conversation",
    {
      title: "Read a conversation",
      description:
        "Messages with one person, oldest first, ending with the latest. Page back with `before`. Reading doesn't mark them read: use mark_read.",
      input: { number, contact, before, limit: limit(200, 50) },
      readOnly: true,
    },
    (input) => messages.readChat(input),
  );

  tool(
    "search_messages",
    {
      title: "Search messages",
      description: "Messages whose text or caption contains the words, newest first.",
      input: {
        text: z.string().min(2),
        number,
        contact: contact.optional(),
        limit: limit(100, 20),
      },
      readOnly: true,
    },
    (input) => messages.search(input),
  );

  tool(
    "get_media",
    {
      title: "Get a message's media",
      description:
        "A link to the photo, video, audio or document of a message, valid for 15 minutes.",
      input: { messageId: z.string().describe("The message id, from read_conversation.") },
      readOnly: true,
    },
    ({ messageId }) => mediaLink(messageId),
  );

  tool(
    "get_message_status",
    {
      title: "Get a message's status",
      description: "Whether a sent message was delivered or read, or why it failed.",
      input: { messageId: z.string() },
      readOnly: true,
    },
    ({ messageId }) => messages.status(messageId),
  );

  tool(
    "send_message",
    {
      title: "Send a message",
      description:
        "Sends text, or a file by public URL, to a person who wrote within the last 24 hours. Outside that window use send_template.",
      input: {
        number,
        contact,
        text: z
          .string()
          .min(1)
          .max(4096)
          .optional()
          .describe("The message, or the caption of a file."),
        media: z
          .object({
            kind: z.enum(["image", "video", "audio", "document"]),
            url: z.url().describe("A public https link WhatsApp can download."),
            filename: z.string().optional().describe("For documents."),
          })
          .optional(),
        replyTo: z.string().optional().describe("The id of the message this answers."),
      },
    },
    async ({ media, text, ...rest }) => {
      if (media) {
        return messages.sendMedia({ ...rest, ...media, caption: text });
      }
      if (!text) throw new Refusal("Give the text to send, or a file.");
      return messages.sendText({ ...rest, text });
    },
  );

  tool(
    "send_template",
    {
      title: "Send a template",
      description:
        "Sends an approved template: the only way to write first, or after the 24-hour window. Fill its {{n}} variables through components, as in the WhatsApp Cloud API.",
      input: {
        number,
        contact,
        name: z.string().min(1),
        language: z.string().min(2).describe("The template's language code, e.g. en_US or it."),
        components: z
          .array(z.record(z.string(), z.unknown()))
          .optional()
          .describe('E.g. [{"type":"body","parameters":[{"type":"text","text":"Anna"}]}]'),
      },
    },
    (input) => messages.sendTemplate(input),
  );

  tool(
    "mark_read",
    {
      title: "Mark a conversation read",
      description:
        "Marks the person's messages read: they see blue ticks, and the chat's unread count clears.",
      input: { number, contact },
    },
    (input) => messages.markRead(input),
  );

  tool(
    "list_templates",
    {
      title: "List templates",
      description: "The business account's message templates and their review status.",
      input: {
        number,
        status: z.enum(["APPROVED", "PENDING", "REJECTED", "PAUSED", "DISABLED"]).optional(),
      },
      readOnly: true,
    },
    (input) => templates.list(input),
  );

  tool(
    "get_template",
    {
      title: "Get a template",
      description:
        "One template's components in each of its languages, to see which variables it needs.",
      input: { number, name: z.string(), language: z.string().optional() },
      readOnly: true,
    },
    (input) => templates.get(input),
  );

  tool(
    "create_template",
    {
      title: "Create a template",
      description:
        "Submits a template for Meta's review, usually minutes to hours. Components as in the WhatsApp Cloud API, e.g. " +
        '[{"type":"BODY","text":"Hi {{1}}, your appointment is on {{2}}","example":{"body_text":[["Anna","Friday 3pm"]]}}].',
      input: {
        number,
        name: z
          .string()
          .regex(/^[a-z0-9_]{1,512}$/)
          .describe("Lowercase letters, digits and underscores."),
        language: z.string().min(2),
        category: z.enum(["MARKETING", "UTILITY", "AUTHENTICATION"]),
        components: z.array(z.record(z.string(), z.unknown())).min(1),
      },
    },
    (input) => templates.create(input),
  );

  tool(
    "delete_template",
    {
      title: "Delete a template",
      description: "Deletes a template in every language. Its name can't be reused for 30 days.",
      input: { number, name: z.string() },
      destructive: true,
    },
    (input) => templates.remove(input),
  );

  return server;
}
