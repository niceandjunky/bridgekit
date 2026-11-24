/**
 * MCP RPC Shipping Driver
 * 
 * Implements the shipping driver interface to send TAR sequences to Core
 * via Model Context Protocol (MCP) RPC calls.
 */

export interface ShippingDriverConfig {
  url: string;
  secret?: string;
  timeoutMs?: number;
}

export interface TARSequence {
  triggerId: string;
  sourceSystem: string;
  eventType: string;
  rawPayload: unknown;
  actions: TARAction[];
}

export interface TARAction {
  actionId: string;
  actionIndex: number;
  targetSystem: string;
  status: string;
  rawPayload?: unknown;
  resultId?: string;
  resultHttpStatus?: number | null;
  resultStatus?: string;
  resultMessage?: string;
  resultPayload?: unknown;
}

export class MCPRPCDriver {
  private url: string;
  private secret?: string;
  private timeoutMs: number;

  constructor(config: ShippingDriverConfig) {
    this.url = config.url;
    this.secret = config.secret;
    this.timeoutMs = config.timeoutMs || 5000;
  }

  /**
   * Ship a TAR sequence to Core via MCP RPC.
   * Logs Trigger, then Action(s), then Result(s) in order.
   * 
   * @param tar The TAR sequence to ship
   * @returns HTTP status code from Core (200-599)
   * @throws Error if network or unexpected error occurs
   */
  async ship(tar: TARSequence): Promise<number> {
    try {
      // Log Trigger
      await this.logTrigger(tar.triggerId, tar.sourceSystem, tar.eventType, tar.rawPayload);

      // Log each Action and its Result
      for (const action of tar.actions) {
        await this.logAction(
          tar.triggerId,
          action.actionIndex,
          action.targetSystem,
          action.status,
          action.rawPayload
        );

        if (action.resultId) {
          await this.logResult(
            tar.triggerId,
            action.actionIndex,
            action.resultStatus || 'pending',
            action.resultHttpStatus ?? null,
            action.resultMessage,
            action.resultPayload
          );
        }
      }

      return 200;
    } catch (error) {
      if (error instanceof HTTPError) {
        return error.statusCode;
      }
      throw error;
    }
  }

  private async logTrigger(
    transactionId: string,
    sourceSystem: string,
    eventType: string,
    rawPayload: unknown
  ): Promise<void> {
    await this.rpc('core_log_trigger', {
      transaction_id: transactionId,
      source_system: sourceSystem,
      event_type: eventType,
      raw_payload: rawPayload,
    });
  }

  private async logAction(
    transactionId: string,
    actionIndex: number,
    targetSystem: string,
    status: string,
    rawPayload?: unknown
  ): Promise<void> {
    await this.rpc('core_log_action', {
      transaction_id: transactionId,
      action_index: actionIndex,
      target_system: targetSystem,
      status,
      transformed_payload: rawPayload,
    });
  }

  private async logResult(
    transactionId: string,
    actionIndex: number,
    status: string,
    httpStatus: number | null,
    message?: string,
    rawPayload?: unknown
  ): Promise<void> {
    await this.rpc('core_log_result', {
      transaction_id: transactionId,
      action_index: actionIndex,
      http_status: httpStatus,
      status,
      message,
      response_payload: rawPayload,
    });
  }

  private async rpc(method: string, params: unknown): Promise<unknown> {
    const response = await fetch(`${this.url}/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(this.secret && { 'Authorization': `Bearer ${this.secret}` }),
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        method,
        params,
        id: `${method}-${Date.now()}`,
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!response.ok) {
      throw new HTTPError(response.status, `RPC call to ${method} failed`);
    }

    const result = (await response.json()) as Record<string, unknown>;
    if (result.error) {
      throw new Error(`RPC error from ${method}: ${(result.error as Record<string, unknown>).message}`);
    }

    return result.result;
  }
}

class HTTPError extends Error {
  constructor(
    public statusCode: number,
    message: string
  ) {
    super(message);
    this.name = 'HTTPError';
  }
}
