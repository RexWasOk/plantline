export interface ErpMessage {
  id: string;
  eventType: string;
  aggregateType: string;
  aggregateId: number;
  occurredAt: string;
  payload: Record<string, unknown>;
}

/** Port to the ERP. Swap this for an SAP OData or IDoc adapter without touching the domain. */
export interface ErpClient {
  send(message: ErpMessage): Promise<{ reference: string }>;
}

export class ErpError extends Error {
  constructor(
    message: string,
    /** Permanent failures (the ERP rejected the content) are not retried. */
    readonly permanent: boolean,
  ) {
    super(message);
  }
}

export class HttpErpClient implements ErpClient {
  constructor(private readonly options: { baseUrl: string; apiKey: string; timeoutMs: number }) {}

  async send(message: ErpMessage): Promise<{ reference: string }> {
    let response: Response;
    try {
      response = await fetch(new URL('/api/v1/documents', this.options.baseUrl), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': this.options.apiKey,
          // The ERP must treat a repeat of the same event as the same document.
          'idempotency-key': message.id,
        },
        body: JSON.stringify(message),
        signal: AbortSignal.timeout(this.options.timeoutMs),
      });
    } catch (error) {
      throw new ErpError(`ERP unreachable: ${(error as Error).message}`, false);
    }
    if (!response.ok) {
      // Auth, timeout and rate-limit problems can be fixed or will pass; other 4xx will not.
      const permanent =
        response.status >= 400 &&
        response.status < 500 &&
        ![401, 403, 408, 429].includes(response.status);
      throw new ErpError(`ERP answered ${response.status}`, permanent);
    }
    const body = (await response.json()) as { documentNumber?: string };
    if (!body.documentNumber) throw new ErpError('ERP response had no document number', false);
    return { reference: body.documentNumber };
  }
}
