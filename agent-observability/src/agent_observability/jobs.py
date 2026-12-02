import asyncio
from uuid import UUID

from sqlalchemy import select
from agent_observability import memory, repositories, summarization, trace
from agent_observability.config import Settings
from agent_observability.db import SessionLocal
from agent_observability.models import JobStatus, MemoryJob


async def process_memory_job(job_id: UUID, settings: Settings, llm=None) -> None:
    async with SessionLocal() as db:
        job = await db.get(MemoryJob, job_id)
        if job is None or job.status == JobStatus.SUCCEEDED.value:
            return
        job.status = JobStatus.RUNNING.value
        job.attempts += 1
        await db.commit()
        try:
            messages = await repositories.list_recent_messages(db, job.user_id, job.conversation_id, 20)
            if len(messages) >= 2:
                candidates = await memory.extract_memory_candidates(llm, messages[-2].content, messages[-1].content)
                await memory.persist_candidates(db, job.user_id, job.conversation_id, candidates, settings)
                trace.memory_extraction_counter.add(1, {"status": "success"})
            job.status = JobStatus.SUCCEEDED.value
            job.error_message = None
            await db.commit()
        except Exception as exc:
            trace.memory_extraction_counter.add(1, {"status": "failed"})
            job.status = JobStatus.FAILED.value
            job.error_message = str(exc)[:1000]
            await db.commit()


async def process_summary_job(job_id: UUID, settings: Settings, llm=None) -> None:
    async with SessionLocal() as db:
        job = await db.get(MemoryJob, job_id)
        if job is None or job.status == JobStatus.SUCCEEDED.value:
            return
        try:
            messages = await repositories.list_recent_messages(db, job.user_id, job.conversation_id, 100)
            summary = await repositories.get_summary(db, job.user_id, job.conversation_id)
            if await summarization.should_summarize(messages, summary):
                content = await summarization.build_conversation_summary(messages, summary.content if summary else None, llm)
                await repositories.upsert_summary(db, job.user_id, job.conversation_id, content, messages[-1].id)
            job.status = JobStatus.SUCCEEDED.value
            await db.commit()
        except Exception as exc:
            job.status = JobStatus.FAILED.value
            job.error_message = str(exc)[:1000]
            await db.commit()


async def run_pending_jobs_once(settings: Settings) -> None:
    async with SessionLocal() as db:
        result = await db.execute(
            select(MemoryJob)
            .where(
                MemoryJob.status.in_([
                    JobStatus.PENDING.value,
                    JobStatus.RUNNING.value,
                    JobStatus.FAILED.value,
                ]),
                MemoryJob.attempts < 5,
            )
            .order_by(MemoryJob.created_at)
            .limit(20)
        )
        jobs = list(result.scalars())
    for job in jobs:
        if job.job_type == "memory_extraction":
            await process_memory_job(job.id, settings)
        elif job.job_type == "conversation_summary":
            await process_summary_job(job.id, settings)


async def worker_loop(settings: Settings, interval_seconds: float = 2.0) -> None:
    while True:
        try:
            await run_pending_jobs_once(settings)
        except asyncio.CancelledError:
            raise
        except Exception:
            pass
        await asyncio.sleep(interval_seconds)
