import { withTenant, type TenantScopedClient } from "@dep/db";

export { INVOICE_FIELDS } from "./invoice-fields.js";

export type FieldType = "STRING" | "NUMBER" | "DATE" | "CURRENCY" | "ENUM" | "BOOLEAN";

export interface FieldDefinitionInput {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  isLineItem?: boolean;
  /** Fields sharing a groupKey are extracted together in one call — see docs/PLAN.md §2. */
  groupKey: string;
  neverWrong?: boolean;
}

export interface ResolvedField extends FieldDefinitionInput {
  id: string;
}

export interface SchemaVersionSummary {
  id: string;
  schemaId: string;
  version: number;
  isActive: boolean;
  fields: ResolvedField[];
}

interface RawVersion {
  id: string;
  schemaId: string;
  version: number;
  isActive: boolean;
  fields: Array<{
    id: string;
    key: string;
    label: string;
    type: string;
    required: boolean;
    isLineItem: boolean;
    groupKey: string;
    neverWrong: boolean;
  }>;
}

function toSummary(version: RawVersion): SchemaVersionSummary {
  return {
    id: version.id,
    schemaId: version.schemaId,
    version: version.version,
    isActive: version.isActive,
    fields: version.fields.map((f) => ({
      id: f.id,
      key: f.key,
      label: f.label,
      type: f.type as FieldType,
      required: f.required,
      isLineItem: f.isLineItem,
      groupKey: f.groupKey,
      neverWrong: f.neverWrong,
    })),
  };
}

async function loadVersion(
  tx: TenantScopedClient,
  schemaVersionId: string,
): Promise<SchemaVersionSummary | null> {
  const version = await tx.schemaVersion.findUnique({
    where: { id: schemaVersionId },
    include: { fields: true },
  });
  return version ? toSummary(version) : null;
}

/** Creates a schema and its first version (version 1, active). */
export async function createSchema(params: {
  tenantId: string;
  documentTypeId: string;
  name: string;
  fields: FieldDefinitionInput[];
}): Promise<SchemaVersionSummary> {
  const { tenantId, documentTypeId, name, fields } = params;
  return withTenant(tenantId, async (tx) => {
    const schema = await tx.schema.create({
      data: { tenantId, documentTypeId, name },
    });
    const version = await tx.schemaVersion.create({
      data: {
        tenantId,
        schemaId: schema.id,
        version: 1,
        isActive: true,
        fields: {
          create: fields.map((f) => ({
            tenantId,
            key: f.key,
            label: f.label,
            type: f.type,
            required: f.required ?? false,
            isLineItem: f.isLineItem ?? false,
            groupKey: f.groupKey,
            neverWrong: f.neverWrong ?? false,
          })),
        },
      },
      include: { fields: true },
    });
    return toSummary(version);
  });
}

/**
 * Creates a new version of an existing schema — this is "editing a schema"
 * per Gate 2. The previous active version is marked inactive so new
 * extraction jobs pick up the new one, but it is never deleted or mutated,
 * so extractions created against it keep resolving to the exact field set
 * they were extracted with (see resolveSchemaVersion).
 */
export async function createSchemaVersion(params: {
  tenantId: string;
  schemaId: string;
  fields: FieldDefinitionInput[];
}): Promise<SchemaVersionSummary> {
  const { tenantId, schemaId, fields } = params;
  return withTenant(tenantId, async (tx) => {
    const latest = await tx.schemaVersion.findFirst({
      where: { schemaId },
      orderBy: { version: "desc" },
    });
    const nextVersion = (latest?.version ?? 0) + 1;

    if (latest) {
      await tx.schemaVersion.update({
        where: { id: latest.id },
        data: { isActive: false },
      });
    }

    const version = await tx.schemaVersion.create({
      data: {
        tenantId,
        schemaId,
        version: nextVersion,
        isActive: true,
        fields: {
          create: fields.map((f) => ({
            tenantId,
            key: f.key,
            label: f.label,
            type: f.type,
            required: f.required ?? false,
            isLineItem: f.isLineItem ?? false,
            groupKey: f.groupKey,
            neverWrong: f.neverWrong ?? false,
          })),
        },
      },
      include: { fields: true },
    });
    return toSummary(version);
  });
}

/** The version new extraction jobs should use for this tenant/document type. */
export async function getActiveSchemaVersion(params: {
  tenantId: string;
  documentTypeId: string;
}): Promise<SchemaVersionSummary | null> {
  const { tenantId, documentTypeId } = params;
  return withTenant(tenantId, async (tx) => {
    const version = await tx.schemaVersion.findFirst({
      where: { isActive: true, schema: { documentTypeId, tenantId } },
      include: { fields: true },
      orderBy: { version: "desc" },
    });
    return version ? toSummary(version) : null;
  });
}

/**
 * Resolves a *specific* schema version by id, regardless of whether it is
 * still active. Extractions must always resolve their schema through this
 * function — never getActiveSchemaVersion — so editing a schema can never
 * change what an existing extraction means.
 */
export async function resolveSchemaVersion(params: {
  tenantId: string;
  schemaVersionId: string;
}): Promise<SchemaVersionSummary | null> {
  const { tenantId, schemaVersionId } = params;
  return withTenant(tenantId, (tx) => loadVersion(tx, schemaVersionId));
}
