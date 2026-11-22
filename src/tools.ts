import { z } from 'zod';

// The tools = the READ endpoints of /api/ai of ErApi (src/routes/ai). Each tool has a fixed path; the input is validated here (zod, the same fields as the Joi schemas of ErApi) and again by ErApi.
// The company and the user are NOT inputs: ErApi takes them from the token. No tool here changes data (the endpoints SetTicketComment, SetRepairLogAdd, SendChat, ... are not exposed).

const date = z.string().regex(/^(\d{4}-\d{2}-\d{2}|\d{2}\/\d{2}\/\d{4})$/, 'use YYYY-MM-DD or MM/DD/YYYY');
const id = z.union([z.string().regex(/^\d+$/), z.number().int().min(1)]);
const text = z.union([z.string(), z.number()]);

export interface ToolDef {
    name: string;
    title: string;
    description: string;
    path: string; // fixed path on ErApi
    shape: z.ZodRawShape;
}

export const TOOLS: ToolDef[] = [
    {
        name: 'get_ticket',
        title: 'Search repair tickets',
        description: 'Search the repair tickets of the company (all manufacturers). Every filter is optional; combine them to narrow the result. OverallStatus: O open, P pending, OP open or pending, C completed, CF completed or finished, N cancelled, OC / OCF combinations. Dates are YYYY-MM-DD or MM/DD/YYYY. Search is free text (customer name, phone, address, ticket number).',
        path: '/api/ai/GetTicket',
        shape: {
            TicketNo: text.optional().describe('exact ticket number'),
            RefType: text.optional().describe('the source of the ticket (ER, SS, LG, SP, ...)'),
            AccountId: text.optional(),
            OverallStatus: z.enum(['O', 'P', 'OP', 'C', 'CF', 'N', 'OC', 'OCF']).optional(),
            Search: z.string().optional().describe('free text'),
            ScheduleDateFrom: date.optional(), ScheduleDateTo: date.optional(),
            CreateDateFrom: date.optional(), CreateDateTo: date.optional(),
            CompleteDateFrom: date.optional(), CompleteDateTo: date.optional(),
            CancelDateFrom: date.optional(), CancelDateTo: date.optional(),
            LocationId: text.optional(),
            TechUserId: text.optional().describe('the technician (see get_technician_list)'),
            RepairStatus: text.optional().describe('see get_repair_status'),
            RedoYn: z.enum(['Y', 'N']).optional().describe('Y = only redo (repeat repair) tickets')
        }
    },
    {
        name: 'get_ticket_part',
        title: 'Parts of a ticket',
        description: 'The parts of one ticket (part number, quantity, status, PO and ETA). OverallStatus is the one-letter group of the part status (see get_part_status).',
        path: '/api/ai/GetTicketPart',
        shape: {
            TicketNo: z.string().describe('required'),
            RefType: z.string().optional(),
            OverallStatus: z.string().max(1).optional(),
            IncludeDeletedYn: z.enum(['Y', 'N']).optional().describe('default N')
        }
    },
    {
        name: 'get_repair_log',
        title: 'Visits of a ticket',
        description: 'The repair logs (visits) of one ticket: schedule, technician, check in / out, symptom, diagnosis, resolution.',
        path: '/api/ai/GetRepairLog',
        shape: { RefType: z.string(), TicketNo: z.string() }
    },
    {
        name: 'get_repair_status',
        title: 'Repair statuses',
        description: 'The list of repair statuses of the company (code, description, overall status). Use it to translate or filter the RepairStatus of a ticket or visit.',
        path: '/api/ai/GetRepairStatus',
        shape: {
            RepairStatus: z.string().max(10).optional(),
            OverallStatus: z.string().max(1).optional(),
            InitialYn: z.enum(['Y', 'N']).optional()
        }
    },
    {
        name: 'get_part_status',
        title: 'Part statuses',
        description: 'The list of part statuses of the company (code, description, overall status).',
        path: '/api/ai/GetPartStatus',
        shape: { PartStatus: z.string().max(10).optional(), OverallStatus: z.string().max(1).optional() }
    },
    {
        name: 'get_time_slot',
        title: 'Time slots',
        description: 'The appointment time slots of the company.',
        path: '/api/ai/GetTimeSlot',
        shape: {}
    },
    {
        name: 'get_product_category',
        title: 'Product categories',
        description: 'The product categories that the company repairs.',
        path: '/api/ai/GetProductCategory',
        shape: {}
    },
    {
        name: 'get_technician_list',
        title: 'Technicians for a ticket',
        description: 'The technicians that can take a given ticket (no login, contact or payroll data is returned).',
        path: '/api/ai/GetTechnicianList',
        shape: { RefType: z.string(), TicketNo: z.string() }
    },
    {
        name: 'get_available_schedule_by_tech',
        title: 'Available days of a technician',
        description: 'The days on which a technician can take a ticket, starting at StartDate, for Days days (1-366, default 14).',
        path: '/api/ai/GetAvailScheduleByTech',
        shape: {
            TechUserId: id,
            RefType: z.string().describe('the ticket the schedule is for'),
            TicketNo: z.string(),
            StartDate: date,
            Days: z.number().int().min(1).max(366).optional()
        }
    },
    {
        name: 'get_chat',
        title: 'SMS chat with a customer',
        description: 'The SMS chat messages with a customer. Give PhoneNo or CxEmail (one of them is required). Range: today (default), week, month.',
        path: '/api/ai/GetChat',
        shape: {
            PhoneNo: z.string().optional(),
            CxEmail: z.string().optional(),
            Range: z.enum(['today', 'week', 'month']).optional()
        }
    },
    {
        name: 'get_ss_ticket',
        title: 'Samsung ticket detail',
        description: 'The detail of a Samsung (GSPN) ticket. RepairLogId selects the visit to show (optional).',
        path: '/api/ai/ss/GetSsTicket',
        shape: { TicketNo: z.string(), RepairLogId: id.optional() }
    }
];
