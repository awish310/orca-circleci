export type Fetcher = (
  url: string,
  init?: { headers?: Record<string, string>; method?: string; body?: string }
) => Promise<{ status: number; json(): Promise<unknown> }>

export type WorkflowStatus =
  | 'success'
  | 'running'
  | 'not_run'
  | 'failed'
  | 'error'
  | 'failing'
  | 'on_hold'
  | 'canceled'
  | 'unauthorized'

export type JobStatus =
  | 'success'
  | 'running'
  | 'not_run'
  | 'failed'
  | 'retried'
  | 'queued'
  | 'not_running'
  | 'infrastructure_fail'
  | 'timedout'
  | 'on_hold'
  | 'terminated-unknown'
  | 'blocked'
  | 'canceled'
  | 'unauthorized'

export type Pipeline = {
  id: string
  number: number
  state: string
  branch: string | null
  createdAt: number
}

export type Workflow = {
  id: string
  name: string
  status: WorkflowStatus
  createdAt: number
}

export type Job = {
  id: string
  name: string
  status: JobStatus
  type: 'approval' | 'build'
  jobNumber: number | null
  startedAt: number | null
  stoppedAt: number | null
}

export type FailedTest = {
  classname: string
  name: string
  message: string
  runTime: number
}

export type OrgPipeline = {
  id: string
  number: number
  slug: string
  repo: string
  branch: string | null
  createdAt: number
  triggeredBy: string
}

export type ErrorKind = 'auth' | 'notFound' | 'rateLimited' | 'network' | 'unknown'

export class CircleCIError extends Error {
  readonly kind: ErrorKind
  readonly status: number

  constructor(kind: ErrorKind, status: number, message: string) {
    super(message)
    this.name = 'CircleCIError'
    this.kind = kind
    this.status = status
  }
}

const BASE = 'https://circleci.com/api/v2'

function kindFor(status: number): ErrorKind {
  if (status === 401 || status === 403) return 'auth'
  if (status === 404) return 'notFound'
  if (status === 429) return 'rateLimited'
  return 'unknown'
}

function epoch(value: unknown): number {
  const ms = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isNaN(ms) ? 0 : ms
}

function epochOrNull(value: unknown): number | null {
  const ms = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isNaN(ms) ? null : ms
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function items(body: unknown): Record<string, unknown>[] {
  const list = (body as { items?: unknown })?.items
  return Array.isArray(list) ? (list as Record<string, unknown>[]) : []
}

/** Both pipeline-list endpoints return the same item shape and the same page token. */
function page(body: unknown): { pipelines: OrgPipeline[]; nextPageToken: string | null } {
  const pipelines = items(body).map((raw) => {
    const slug = str(raw.project_slug)
    return {
      id: str(raw.id),
      number: typeof raw.number === 'number' ? raw.number : 0,
      slug,
      repo: slug.split('/').slice(2).join('/'),
      branch: str((raw.vcs as { branch?: unknown })?.branch) || null,
      createdAt: epoch(raw.created_at),
      triggeredBy: str(((raw.trigger as { actor?: { login?: unknown } })?.actor ?? {}).login)
    }
  })
  return {
    pipelines,
    nextPageToken: str((body as { next_page_token?: unknown })?.next_page_token) || null
  }
}

export class CircleCI {
  readonly #token: string
  readonly #fetch: Fetcher

  constructor(token: string, fetcher: Fetcher) {
    this.#token = token
    this.#fetch = fetcher
  }

  async #get(path: string): Promise<unknown> {
    let response: { status: number; json(): Promise<unknown> }
    try {
      response = await this.#fetch(`${BASE}${path}`, {
        headers: { 'Circle-Token': this.#token }
      })
    } catch (error) {
      throw new CircleCIError('network', 0, (error as Error).message)
    }
    if (response.status >= 400) {
      throw new CircleCIError(kindFor(response.status), response.status, `CircleCI ${response.status}`)
    }
    return response.json()
  }

  async listPipelines(slug: string, branch: string): Promise<Pipeline[]> {
    const body = await this.#get(
      `/project/${slug}/pipeline?branch=${encodeURIComponent(branch)}`
    )
    return items(body).map((raw) => this.#pipeline(raw))
  }

  async getPipeline(pipelineId: string): Promise<Pipeline> {
    return this.#pipeline((await this.#get(`/pipeline/${pipelineId}`)) as Record<string, unknown>)
  }

  #pipeline(raw: Record<string, unknown>): Pipeline {
    return {
      id: str(raw.id),
      number: typeof raw.number === 'number' ? raw.number : 0,
      state: str(raw.state),
      branch: str((raw.vcs as { branch?: unknown })?.branch) || null,
      createdAt: epoch(raw.created_at)
    }
  }

  async listWorkflows(pipelineId: string): Promise<Workflow[]> {
    const body = await this.#get(`/pipeline/${pipelineId}/workflow`)
    return items(body).map((raw) => ({
      id: str(raw.id),
      name: str(raw.name),
      status: str(raw.status) as WorkflowStatus,
      createdAt: epoch(raw.created_at)
    }))
  }

  async listJobs(workflowId: string): Promise<Job[]> {
    const body = await this.#get(`/workflow/${workflowId}/job`)
    return items(body).map((raw) => ({
      id: str(raw.id),
      name: str(raw.name),
      status: str(raw.status) as JobStatus,
      type: raw.type === 'approval' ? 'approval' : 'build',
      jobNumber: typeof raw.job_number === 'number' ? raw.job_number : null,
      startedAt: epochOrNull(raw.started_at),
      stoppedAt: epochOrNull(raw.stopped_at)
    }))
  }

  async listFailedTests(slug: string, jobNumber: number): Promise<FailedTest[]> {
    const failures: FailedTest[] = []
    let pageToken: string | null = null

    do {
      const query: string = pageToken ? `?page-token=${encodeURIComponent(pageToken)}` : ''
      const body: unknown = await this.#get(`/project/${slug}/${jobNumber}/tests${query}`)
      for (const raw of items(body)) {
        if (raw.result !== 'failure') continue
        failures.push({
          classname: str(raw.classname),
          name: str(raw.name),
          message: str(raw.message),
          runTime: typeof raw.run_time === 'number' ? raw.run_time : 0
        })
      }
      pageToken = str((body as { next_page_token?: unknown })?.next_page_token) || null
    } while (pageToken)

    return failures
  }

  async listOrgPipelines(
    orgSlug: string,
    mine: boolean,
    pageToken?: string
  ): Promise<{ pipelines: OrgPipeline[]; nextPageToken: string | null }> {
    const query = new URLSearchParams({ 'org-slug': orgSlug, mine: String(mine) })
    if (pageToken) query.set('page-token', pageToken)
    return page(await this.#get(`/pipeline?${query.toString()}`))
  }

  /** Every project in the org. CircleCI v2 has no project-list endpoint, so this goes through
   *  the Insights org summary — the one response that names them all. Shape-tolerant on purpose:
   *  a body it does not recognise yields no names rather than throwing. */
  async listProjects(orgSlug: string): Promise<string[]> {
    const body = await this.#get(`/insights/${orgSlug}/summary?reporting-window=last-90-days`)
    const all = (body as { all_projects?: unknown })?.all_projects
    if (Array.isArray(all)) return all.filter((name): name is string => typeof name === 'string')
    const data = (body as { org_project_data?: unknown })?.org_project_data
    if (!Array.isArray(data)) return []
    return data
      .map((entry) => str((entry as { project_name?: unknown })?.project_name))
      .filter(Boolean)
  }

  /** One project's own pipelines. The org feed only carries what built recently, so scoping it
   *  to a quiet repo finds nothing — that repo has to be asked directly. */
  async listProjectPipelines(
    projectSlug: string,
    mine: boolean,
    pageToken?: string
  ): Promise<{ pipelines: OrgPipeline[]; nextPageToken: string | null }> {
    const query = pageToken ? `?page-token=${encodeURIComponent(pageToken)}` : ''
    // `/pipeline/mine` is the per-project equivalent of the org feed's `mine=true`.
    const path = `/project/${projectSlug}/pipeline${mine ? '/mine' : ''}`
    return page(await this.#get(`${path}${query}`))
  }

  /** `approvalRequestId` is the held job's UUID `id`. A job number here builds a broken URL. */
  async approve(workflowId: string, approvalRequestId: string): Promise<void> {
    await this.#post(`/workflow/${workflowId}/approve/${approvalRequestId}`)
  }

  async rerun(
    workflowId: string,
    options: { fromFailed: boolean }
  ): Promise<{ workflowId: string }> {
    const body = await this.#post(`/workflow/${workflowId}/rerun`, {
      from_failed: options.fromFailed
    })
    return { workflowId: str((body as { workflow_id?: unknown })?.workflow_id) }
  }

  async cancel(workflowId: string): Promise<void> {
    await this.#post(`/workflow/${workflowId}/cancel`)
  }

  async #post(path: string, body?: unknown): Promise<unknown> {
    let response: { status: number; json(): Promise<unknown> }
    try {
      response = await this.#fetch(`${BASE}${path}`, {
        method: 'POST',
        headers: { 'Circle-Token': this.#token, 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      })
    } catch (error) {
      throw new CircleCIError('network', 0, (error as Error).message)
    }
    if (response.status >= 400) {
      throw new CircleCIError(
        kindFor(response.status),
        response.status,
        `CircleCI ${response.status}`
      )
    }
    return response.json()
  }
}
