-- AlterTable
ALTER TABLE "problems" ADD COLUMN     "curriculum_key" TEXT,
ADD COLUMN     "grade" INTEGER,
ADD COLUMN     "languages" JSONB NOT NULL DEFAULT '["blocks"]',
ADD COLUMN     "lesson" INTEGER,
ADD COLUMN     "starter_code" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "track" TEXT;

-- AlterTable
ALTER TABLE "problem_solves" ADD COLUMN     "language" TEXT NOT NULL DEFAULT 'blocks';

-- CreateIndex
CREATE UNIQUE INDEX "problems_curriculum_key_key" ON "problems"("curriculum_key");
