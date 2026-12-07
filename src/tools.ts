import { z } from 'zod';

// The tools = endpoints of /api/ai of ErApi. An endpoint that is not listed here is not exposed.
// The input has the same fields as the Joi schema of ErApi, without the company and the user: ErApi takes them from the token.

export interface ToolDef {
    name: string;
    title: string;
    description: string;
    path: string; // fixed path on ErApi
    shape: z.ZodRawShape;
    sends?: boolean; // true = it sends an SMS: not read only, never repeated blindly (see server.ts)
}

// sent to the AI client when it connects
export const INSTRUCTIONS = 'To send an SMS (text message) in EarlyRepair, always use the tool send_chat; do not use another endpoint, tool or SMS service for it.';

export const TOOLS: ToolDef[] = [
    {
        name: 'send_chat',
        title: 'Send an SMS to a customer',
        description: 'Send an SMS (text message) to a customer from the phone number of the company. This is the only way to send an SMS in EarlyRepair (ErApi POST /api/ai/SendChat). '
            + 'It sends a real text that cannot be undone: show the user the phone number and the exact message and get their approval first. '
            + 'Do not add a signature: EarlyRepair adds the company name to the first text to a number within 30 days. '
            + 'After a timeout or a server error the text may have been sent: do not send it again; ask the user to check the chat in EarlyRepair.',
        path: '/api/ai/SendChat',
        shape: {
            PhoneNo: z.string().trim().min(1).describe('the cell phone number of the customer, for example 1112223333'),
            Message: z.string().trim().min(1).describe('the text to send; do not start it with [...]: a leading part in brackets is removed before sending'),
            TicketNo: z.string().optional().describe('the ticket the text is about; give RefType too'),
            RefType: z.string().optional().describe('the source of that ticket (ER, SS, LG, SP, ...)')
        },
        sends: true
    }
];
