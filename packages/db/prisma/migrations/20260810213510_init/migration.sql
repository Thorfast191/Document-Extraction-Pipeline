-- CreateEnum
CREATE TYPE "FieldType" AS ENUM ('STRING', 'NUMBER', 'DATE', 'CURRENCY', 'ENUM', 'BOOLEAN');

-- CreateEnum
CREATE TYPE "DocumentStatus" AS ENUM ('UPLOADED', 'PARSING', 'PARSED', 'EXTRACTING', 'EXTRACTED', 'VALIDATING', 'NEEDS_REVIEW', 'APPROVED', 'EXPORTED', 'FAILED');

-- CreateEnum
CREATE TYPE "ExtractionStatus" AS ENUM ('PENDING', 'AUTO_APPROVED', 'NEEDS_REVIEW', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "BlockType" AS ENUM ('TEXT', 'HEADING', 'TABLE_CELL', 'IMAGE');

-- CreateEnum
CREATE TYPE "RowKind" AS ENUM ('ITEM', 'SUBTOTAL', 'BUNDLE_COMPONENT');

-- CreateEnum
CREATE TYPE "ValidationStatus" AS ENUM ('PASS', 'FAIL', 'NOT_APPLICABLE');

-- CreateEnum
CREATE TYPE "ValidationSeverity" AS ENUM ('INFO', 'WARNING', 'ERROR');

-- CreateEnum
CREATE TYPE "ReviewStatus" AS ENUM ('PENDING', 'IN_PROGRESS', 'DONE');

-- CreateEnum
CREATE TYPE "ExportFormat" AS ENUM ('CSV', 'JSON', 'WEBHOOK');

-- CreateTable
CREATE TABLE "tenants" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "document_types" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,

    CONSTRAINT "document_types_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "schemas" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "document_type_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "schemas_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "schema_versions" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "schema_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "schema_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fields" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "schema_version_id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "type" "FieldType" NOT NULL,
    "required" BOOLEAN NOT NULL DEFAULT false,
    "is_line_item" BOOLEAN NOT NULL DEFAULT false,
    "group_key" TEXT NOT NULL,
    "never_wrong" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "fields_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "documents" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "document_type_id" TEXT NOT NULL,
    "original_filename" TEXT NOT NULL,
    "storage_uri" TEXT NOT NULL,
    "status" "DocumentStatus" NOT NULL DEFAULT 'UPLOADED',
    "uploaded_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "page_count" INTEGER,

    CONSTRAINT "documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pages" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "page_number" INTEGER NOT NULL,
    "width" DOUBLE PRECISION NOT NULL,
    "height" DOUBLE PRECISION NOT NULL,
    "image_uri" TEXT,

    CONSTRAINT "pages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "blocks" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "page_id" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "block_key" TEXT NOT NULL,
    "type" "BlockType" NOT NULL,
    "text" TEXT,
    "reading_order_index" INTEGER NOT NULL,
    "bbox_x" DOUBLE PRECISION NOT NULL,
    "bbox_y" DOUBLE PRECISION NOT NULL,
    "bbox_width" DOUBLE PRECISION NOT NULL,
    "bbox_height" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "blocks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "extractions" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "schema_version_id" TEXT NOT NULL,
    "status" "ExtractionStatus" NOT NULL DEFAULT 'PENDING',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reprocessed_from_id" TEXT,

    CONSTRAINT "extractions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "extraction_fields" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "extraction_id" TEXT NOT NULL,
    "field_id" TEXT NOT NULL,
    "value" TEXT,
    "normalized_value" TEXT,
    "confidence" DOUBLE PRECISION,
    "grounded" BOOLEAN NOT NULL DEFAULT false,
    "page_id" TEXT,
    "bbox_x" DOUBLE PRECISION,
    "bbox_y" DOUBLE PRECISION,
    "bbox_width" DOUBLE PRECISION,
    "bbox_height" DOUBLE PRECISION,
    "model_self_reported_confidence" DOUBLE PRECISION,

    CONSTRAINT "extraction_fields_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "extraction_line_items" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "extraction_id" TEXT NOT NULL,
    "row_index" INTEGER NOT NULL,
    "row_kind" "RowKind" NOT NULL DEFAULT 'ITEM',
    "parent_line_item_id" TEXT,
    "page_id" TEXT,
    "bbox_x" DOUBLE PRECISION,
    "bbox_y" DOUBLE PRECISION,
    "bbox_width" DOUBLE PRECISION,
    "bbox_height" DOUBLE PRECISION,

    CONSTRAINT "extraction_line_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "extraction_line_item_values" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "line_item_id" TEXT NOT NULL,
    "field_id" TEXT NOT NULL,
    "value" TEXT,
    "normalized_value" TEXT,
    "confidence" DOUBLE PRECISION,
    "grounded" BOOLEAN NOT NULL DEFAULT false,
    "bbox_x" DOUBLE PRECISION,
    "bbox_y" DOUBLE PRECISION,
    "bbox_width" DOUBLE PRECISION,
    "bbox_height" DOUBLE PRECISION,

    CONSTRAINT "extraction_line_item_values_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "validations" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "extraction_id" TEXT NOT NULL,
    "rule_key" TEXT NOT NULL,
    "status" "ValidationStatus" NOT NULL,
    "severity" "ValidationSeverity" NOT NULL,
    "message" TEXT,
    "related_field_ids" TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "validations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "review_items" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "extraction_id" TEXT NOT NULL,
    "status" "ReviewStatus" NOT NULL DEFAULT 'PENDING',
    "assigned_to" TEXT,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "review_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "corrections" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "review_item_id" TEXT NOT NULL,
    "extraction_field_id" TEXT,
    "line_item_value_id" TEXT,
    "original_value" TEXT,
    "corrected_value" TEXT,
    "corrected_by" TEXT NOT NULL,
    "corrected_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "corrections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "exports" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "extraction_id" TEXT NOT NULL,
    "schema_version_id" TEXT NOT NULL,
    "format" "ExportFormat" NOT NULL,
    "exported_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "payload_uri" TEXT NOT NULL,
    "checksum" TEXT NOT NULL,

    CONSTRAINT "exports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "eval_labels" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "field_key" TEXT NOT NULL,
    "is_line_item" BOOLEAN NOT NULL DEFAULT false,
    "line_item_row_index" INTEGER,
    "label_value" TEXT,
    "labelled_by" TEXT NOT NULL,
    "labelled_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "eval_labels_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "document_types_key_key" ON "document_types"("key");

-- CreateIndex
CREATE INDEX "schemas_tenant_id_document_type_id_idx" ON "schemas"("tenant_id", "document_type_id");

-- CreateIndex
CREATE INDEX "schema_versions_schema_id_is_active_idx" ON "schema_versions"("schema_id", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "schema_versions_schema_id_version_key" ON "schema_versions"("schema_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "fields_schema_version_id_key_key" ON "fields"("schema_version_id", "key");

-- CreateIndex
CREATE INDEX "documents_tenant_id_status_uploaded_at_idx" ON "documents"("tenant_id", "status", "uploaded_at");

-- CreateIndex
CREATE UNIQUE INDEX "pages_document_id_page_number_key" ON "pages"("document_id", "page_number");

-- CreateIndex
CREATE INDEX "blocks_page_id_reading_order_index_idx" ON "blocks"("page_id", "reading_order_index");

-- CreateIndex
CREATE UNIQUE INDEX "blocks_document_id_block_key_key" ON "blocks"("document_id", "block_key");

-- CreateIndex
CREATE INDEX "extractions_document_id_created_at_idx" ON "extractions"("document_id", "created_at");

-- CreateIndex
CREATE INDEX "extractions_tenant_id_status_idx" ON "extractions"("tenant_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "extraction_fields_extraction_id_field_id_key" ON "extraction_fields"("extraction_id", "field_id");

-- CreateIndex
CREATE INDEX "extraction_line_items_extraction_id_row_index_idx" ON "extraction_line_items"("extraction_id", "row_index");

-- CreateIndex
CREATE UNIQUE INDEX "extraction_line_item_values_line_item_id_field_id_key" ON "extraction_line_item_values"("line_item_id", "field_id");

-- CreateIndex
CREATE INDEX "validations_extraction_id_idx" ON "validations"("extraction_id");

-- CreateIndex
CREATE INDEX "review_items_tenant_id_status_priority_idx" ON "review_items"("tenant_id", "status", "priority");

-- CreateIndex
CREATE INDEX "corrections_review_item_id_idx" ON "corrections"("review_item_id");

-- CreateIndex
CREATE INDEX "exports_extraction_id_idx" ON "exports"("extraction_id");

-- CreateIndex
CREATE INDEX "eval_labels_document_id_idx" ON "eval_labels"("document_id");

-- AddForeignKey
ALTER TABLE "schemas" ADD CONSTRAINT "schemas_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schemas" ADD CONSTRAINT "schemas_document_type_id_fkey" FOREIGN KEY ("document_type_id") REFERENCES "document_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schema_versions" ADD CONSTRAINT "schema_versions_schema_id_fkey" FOREIGN KEY ("schema_id") REFERENCES "schemas"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fields" ADD CONSTRAINT "fields_schema_version_id_fkey" FOREIGN KEY ("schema_version_id") REFERENCES "schema_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_document_type_id_fkey" FOREIGN KEY ("document_type_id") REFERENCES "document_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pages" ADD CONSTRAINT "pages_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blocks" ADD CONSTRAINT "blocks_page_id_fkey" FOREIGN KEY ("page_id") REFERENCES "pages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extractions" ADD CONSTRAINT "extractions_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extractions" ADD CONSTRAINT "extractions_schema_version_id_fkey" FOREIGN KEY ("schema_version_id") REFERENCES "schema_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extractions" ADD CONSTRAINT "extractions_reprocessed_from_id_fkey" FOREIGN KEY ("reprocessed_from_id") REFERENCES "extractions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extraction_fields" ADD CONSTRAINT "extraction_fields_extraction_id_fkey" FOREIGN KEY ("extraction_id") REFERENCES "extractions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extraction_fields" ADD CONSTRAINT "extraction_fields_field_id_fkey" FOREIGN KEY ("field_id") REFERENCES "fields"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extraction_line_items" ADD CONSTRAINT "extraction_line_items_extraction_id_fkey" FOREIGN KEY ("extraction_id") REFERENCES "extractions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extraction_line_items" ADD CONSTRAINT "extraction_line_items_parent_line_item_id_fkey" FOREIGN KEY ("parent_line_item_id") REFERENCES "extraction_line_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extraction_line_item_values" ADD CONSTRAINT "extraction_line_item_values_line_item_id_fkey" FOREIGN KEY ("line_item_id") REFERENCES "extraction_line_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extraction_line_item_values" ADD CONSTRAINT "extraction_line_item_values_field_id_fkey" FOREIGN KEY ("field_id") REFERENCES "fields"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "validations" ADD CONSTRAINT "validations_extraction_id_fkey" FOREIGN KEY ("extraction_id") REFERENCES "extractions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_items" ADD CONSTRAINT "review_items_extraction_id_fkey" FOREIGN KEY ("extraction_id") REFERENCES "extractions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "corrections" ADD CONSTRAINT "corrections_review_item_id_fkey" FOREIGN KEY ("review_item_id") REFERENCES "review_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exports" ADD CONSTRAINT "exports_extraction_id_fkey" FOREIGN KEY ("extraction_id") REFERENCES "extractions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exports" ADD CONSTRAINT "exports_schema_version_id_fkey" FOREIGN KEY ("schema_version_id") REFERENCES "schema_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eval_labels" ADD CONSTRAINT "eval_labels_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
