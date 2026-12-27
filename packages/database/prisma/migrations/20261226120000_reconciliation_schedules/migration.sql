-- CreateEnum
CREATE TYPE "ScheduleFrequency" AS ENUM ('DAILY', 'WEEKLY', 'MONTHLY');

-- AlterEnum
ALTER TYPE "RunStatus" ADD VALUE 'CANCELED';

-- AlterTable
ALTER TABLE "ReconciliationRun" ADD COLUMN     "scheduleId" UUID,
ADD COLUMN     "scheduledFor" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "ReconciliationSchedule" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "connectionId" UUID,
    "storeId" UUID,
    "frequency" "ScheduleFrequency" NOT NULL,
    "timeOfDay" CHAR(5) NOT NULL,
    "weekday" INTEGER,
    "dayOfMonth" INTEGER,
    "lookbackDays" INTEGER NOT NULL,
    "settlementLagDays" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "nextRunAt" TIMESTAMP(3) NOT NULL,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReconciliationSchedule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ReconciliationSchedule_tenantId_idx" ON "ReconciliationSchedule"("tenantId");

-- CreateIndex
CREATE INDEX "ReconciliationSchedule_active_nextRunAt_idx" ON "ReconciliationSchedule"("active", "nextRunAt");

-- CreateIndex
CREATE UNIQUE INDEX "ReconciliationRun_scheduleId_scheduledFor_key" ON "ReconciliationRun"("scheduleId", "scheduledFor");

-- AddForeignKey
ALTER TABLE "ReconciliationRun" ADD CONSTRAINT "ReconciliationRun_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "ReconciliationSchedule"("id") ON DELETE SET NULL ON UPDATE CASCADE;
