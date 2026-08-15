import { z } from "zod";

declare const identifierBrand: unique symbol;

export type Identifier<Name extends string> = string & {
  readonly [identifierBrand]: Name;
};

const uuidSchema = z.uuid();

function toIdentifier<Name extends string>(value: string): Identifier<Name> {
  return uuidSchema.parse(value) as Identifier<Name>;
}

export type AccountId = Identifier<"AccountId">;
export type BrandId = Identifier<"BrandId">;
export type CommentId = Identifier<"CommentId">;
export type ContentId = Identifier<"ContentId">;
export type PublishingJobId = Identifier<"PublishingJobId">;
export type PublishingTargetId = Identifier<"PublishingTargetId">;
export type UserId = Identifier<"UserId">;
export type WorkspaceId = Identifier<"WorkspaceId">;

export const ids = {
  account: (value: string): AccountId => toIdentifier<"AccountId">(value),
  brand: (value: string): BrandId => toIdentifier<"BrandId">(value),
  comment: (value: string): CommentId => toIdentifier<"CommentId">(value),
  content: (value: string): ContentId => toIdentifier<"ContentId">(value),
  publishingJob: (value: string): PublishingJobId =>
    toIdentifier<"PublishingJobId">(value),
  publishingTarget: (value: string): PublishingTargetId =>
    toIdentifier<"PublishingTargetId">(value),
  user: (value: string): UserId => toIdentifier<"UserId">(value),
  workspace: (value: string): WorkspaceId => toIdentifier<"WorkspaceId">(value),
} as const;
