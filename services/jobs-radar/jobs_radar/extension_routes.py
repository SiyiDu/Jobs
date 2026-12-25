"""Pairing, extension receipts and posting resolution."""
from .async_work import run_lookup, run_outside, run_sync
from .receipt_decision import ReceiptNotice, decide_receipt
from .web_inputs import PairRequest, ReceiptRequest, ResolveRequest, DeviceRequest


def register_extension_routes(api, store, extension, profiles, owner_write, receipt_access):
    from .job_title_routes import register_job_title_routes
    register_job_title_routes(api,store,receipt_access)
    from .account_vault import register_accounts
    register_accounts(api, store, owner_write)

    @api.route('/api/extension/connect', ['POST'], owner_write, PairRequest, max_bytes=1000)
    def extension_connect(request, payload, principal):
        paired = extension.pair(payload.device_id, payload.extension_id)
        if payload.profiles:
            paired['profile_token'] = profiles.grant(payload.device_id)
        return paired

    @api.route('/api/extension/events', ['POST'], receipt_access, ReceiptRequest, max_bytes=8000)
    def extension_event(request, payload, device):
        return extension.receive(device, payload.model_dump(exclude_none=True))

    @api.route('/api/extension/receipt-decision', ['POST'], receipt_access, ReceiptNotice, max_bytes=3000,
               worker_for=lambda _: run_lookup)
    async def receipt_decision(request, payload, device):
        return await run_outside(decide_receipt, payload.notice)

    # Which job a page belongs to is read. A posting the service has to look
    # up outside, or a page with something new to record, takes its own turn.
    @api.route('/api/extension/resolve', ['POST'], receipt_access, ResolveRequest, max_bytes=4000,
               worker_for=lambda _: run_lookup)
    async def extension_resolve(request, payload, device):
        from .smartrecruiters_identity import ensure, target
        if target(payload.url):
            await run_outside(ensure, store, payload.url)
        body = payload.model_dump(exclude_none=True)
        found = await run_lookup(extension.resolve, body, reading=True)
        return found if found is not None else await run_sync(extension.resolve, body)

    @api.route('/api/extension/disconnect', ['POST'], owner_write, DeviceRequest, max_bytes=1000)
    def extension_disconnect(request, payload, principal):
        return extension.disconnect(payload.device_id)
