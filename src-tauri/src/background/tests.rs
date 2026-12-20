use crate::registry::builtin_tools;
use rquickjs::{Context, Ctx, Function, Runtime};
use serde_json::{Value, json};
use std::time::{Duration, Instant};

const TEST_HOST: &str = r#"
const documents = new Map();
const runtimeFiles = new Map();
const openings = [];
const diagnostics = [];
const tasks = new Map();
let now = '2026-12-11 08:59:00';
let workday = true;
let failSave = false;
let config = {};
let nextIo = 0;
function ioReply(reply) {
    const id = String(++nextIo);
    Promise.resolve().then(() => jujuCompleteIo(id, JSON.stringify(reply)));
    return JSON.stringify({ value: id });
}
function timestamp(local) { return Date.parse(local.replace(' ', 'T') + 'Z'); }
function jujuHost(message) {
    const request = JSON.parse(message);
    let value = null;
    switch (request.op) {
        case 'listFiles': return ioReply({ value: [...documents.keys()].map(name => ({ name })) });
        case 'readRuntime': return ioReply({ value: runtimeFiles.get(request.name) ?? { text: null, revision: null } });
        case 'read': value = documents.get(request.name) ?? { text: null, revision: null }; break;
        case 'readConfig': value = { values: config, revision: '1' }; break;
        case 'writeRuntime':
        case 'write': {
            const files = request.op === 'writeRuntime' ? runtimeFiles : documents;
            if (failSave === true || failSave === request.name) {
                failSave = false;
                return ioReply({ error: 'simulated write failure' });
            }
            const revision = files.get(request.name)?.revision ?? null;
            if (revision !== request.revision) return ioReply({ error: 'revision conflict' });
            value = String(Number(revision) + 1);
            files.set(request.name, { text: request.text, revision: value });
            return ioReply({ value });
        }
        case 'now': value = { local: now, timestamp: timestamp(now) }; break;
        case 'localTimestamp': value = timestamp(request.local); break;
        case 'isWorkday': value = workday; break;
        case 'openWindow': openings.push(request); break;
        case 'schedule': tasks.set(request.id, request.at); break;
        case 'diagnostic': diagnostics.push(request); break;
        case 'uuid': value = 'a4fef2b0-2d9e-46cc-8423-a3281b006767'; break;
        case 'emit':
        case 'warn':
        case 'watch':
        case 'closeWindow': break;
        default: throw Error(`unexpected ${request.op}`);
    }
    return ['read', 'readConfig', 'write', 'isWorkday', 'watch'].includes(request.op)
        ? ioReply({ value })
        : JSON.stringify({ value });
}
function reviews() { return JSON.parse(runtimeFiles.get('reviews.json').text); }
function prefs(value) { config = value; }
"#;

fn with_toto(test: impl FnOnce(Ctx<'_>)) {
    let runtime = Runtime::new().unwrap();
    let context = Context::full(&runtime).unwrap();
    let script = builtin_tools::get("toto").unwrap().background.unwrap();
    context.with(|ctx| {
        ctx.eval::<(), _>(TEST_HOST).unwrap();
        ctx.eval::<(), _>(script).unwrap();
        test(ctx);
    });
}

fn event(ctx: &Ctx<'_>, message: Value) -> Value {
    let dispatch: Function = ctx.globals().get("jujuDispatch").unwrap();
    let result: rquickjs::Value = dispatch.call((message.to_string(),)).unwrap();
    let result: String = result.as_promise().unwrap().finish().unwrap();
    serde_json::from_str(&result).unwrap()
}

fn inspect(ctx: &Ctx<'_>, expression: &str) -> Value {
    let result: String = ctx.eval(format!("JSON.stringify({expression})")).unwrap();
    serde_json::from_str(&result).unwrap()
}

#[test]
fn both_reviews_wait_for_display_and_retry_independently() {
    with_toto(|ctx| {
        ctx.eval::<(), _>(
            "prefs({ daily_review_start_time: '09:00', daily_review_end_time: '09:00' })",
        )
        .unwrap();
        assert_eq!(
            event(&ctx, json!({ "type": "start" })),
            json!({ "value": null })
        );
        assert_eq!(inspect(&ctx, "tasks.get('sync')"), json!(1796979600000_i64));
        ctx.eval::<(), _>("now = '2026-12-11 09:00:00'").unwrap();
        event(&ctx, json!({ "type": "task", "id": "sync" }));
        let start = "review:work_start_2026-12-11";
        let end = "review:work_end_2026-12-11";
        assert_eq!(
            inspect(&ctx, "openings.map(x => x.id)"),
            json!([start, end])
        );
        let day = "reviews()['2026-12-11']";
        assert_eq!(inspect(&ctx, &format!("{day}.work_start.state")), "pending");
        let data = event(
            &ctx,
            json!({ "type": "request", "method": "dailyReview",
            "data": { "date": "2026-12-11", "kind": "work_start" } }),
        );
        assert_eq!(data["value"]["activeItems"], json!([]));
        assert_eq!(inspect(&ctx, &format!("{day}.work_start.state")), "pending");
        ctx.eval::<(), _>("failSave = true").unwrap();
        event(&ctx, json!({ "type": "window", "id": start }));
        assert_eq!(inspect(&ctx, &format!("{day}.work_start.state")), "pending");
        event(
            &ctx,
            json!({ "type": "window", "id": end, "error": "window wasn't shown" }),
        );
        assert_eq!(
            inspect(&ctx, &format!("{day}.work_start")),
            "2026-12-11 09:00:00"
        );
        assert_eq!(inspect(&ctx, &format!("{day}.work_end.state")), "pending");
        assert_eq!(inspect(&ctx, "openings.length"), 2);
        ctx.eval::<(), _>("now = '2026-12-11 09:00:30'").unwrap();
        event(&ctx, json!({ "type": "task", "id": "sync" }));
        assert_eq!(
            inspect(&ctx, "openings.map(x => x.id)"),
            json!([start, end, end])
        );
        event(&ctx, json!({ "type": "window", "id": end }));
        assert_eq!(
            inspect(&ctx, &format!("{day}.work_end")),
            "2026-12-11 09:00:30"
        );
        ctx.eval::<(), _>(
            "now = '2026-12-12 00:00:00'; workday = false; prefs({daily_review_workdays: '1'})",
        )
        .unwrap();
        event(&ctx, json!({ "type": "clock" }));
        assert_eq!(inspect(&ctx, "reviews()"), json!({}));
    });
}

#[test]
fn reminders_snooze_confirm_and_finish_in_csv() {
    with_toto(|ctx| {
        event(&ctx, json!({ "type": "start" }));
        let add = event(
            &ctx,
            json!({ "type": "request", "method": "addQuick",
            "data": { "input": "[coffee @ desk] @ 0904 @ 5" } }),
        );
        let id = add["value"]["id"].as_str().unwrap();
        assert_eq!(add["value"]["planned_at"], "2026-12-11 09:04:00");
        assert_eq!(
            event(&ctx, json!({"type":"request","method":"items"}))["value"][0]["reminder_status"],
            "待确认"
        );
        assert_eq!(inspect(&ctx, "openings[0].key"), id);
        event(
            &ctx,
            json!({ "type": "window", "id": format!("item:{id}") }),
        );
        assert_eq!(
            event(
                &ctx,
                json!({ "type": "request", "method": "resolve",
            "data": { "id": id, "expected": "2026-12-11 08:59:00", "snooze": true } })
            ),
            json!({ "value": null })
        );
        assert_eq!(
            event(&ctx, json!({"type":"request","method":"items"}))["value"][0]["reminder_at"],
            "2026-12-11 09:01:00"
        );
        ctx.eval::<(), _>("now = '2026-12-11 09:01:00'").unwrap();
        event(&ctx, json!({ "type": "task", "id": "sync" }));
        assert_eq!(inspect(&ctx, "openings.length"), 2);
        event(
            &ctx,
            json!({ "type": "window", "id": format!("item:{id}") }),
        );
        event(
            &ctx,
            json!({ "type": "request", "method": "resolve",
            "data": { "id": id, "expected": "2026-12-11 09:01:00", "snooze": false } }),
        );
        assert_eq!(
            event(&ctx, json!({"type":"request","method":"items"}))["value"][0]["reminder_status"],
            "已提醒"
        );
        event(
            &ctx,
            json!({ "type": "request", "method": "finish",
            "data": { "id": id, "completed": true, "note": "done" } }),
        );
        assert_eq!(
            event(&ctx, json!({"type":"request","method":"items"}))["value"],
            json!([])
        );
        assert_eq!(
            event(&ctx, json!({"type":"request","method":"history"}))["value"][0]["notes"],
            "done"
        );
    });
}

#[test]
fn history_first_retry_preserves_first_result_even_after_archiving() {
    with_toto(|ctx| {
        event(&ctx, json!({"type":"start"}));
        let added = event(
            &ctx,
            json!({"type":"request","method":"add","data":{
                "content":"事项, \"A\"","notes":"original"
            }}),
        );
        let id = &added["value"]["id"];
        let finish = json!({"type":"request","method":"finish","data":{
            "id":id,"completed":false,"note":"a,\"b\"\r\n第二行"
        }});
        ctx.eval::<(), _>("failSave = 'toto_end.csv'").unwrap();
        assert!(event(&ctx, finish.clone())["error"].is_string());
        let active = json!({"type":"request","method":"items"});
        let history = json!({"type":"request","method":"history"});
        assert_eq!(event(&ctx, active.clone())["value"][0]["id"], *id);
        assert_eq!(event(&ctx, history.clone())["value"], json!([]));

        ctx.eval::<(), _>("failSave = 'toto_ing.csv'").unwrap();
        assert!(event(&ctx, finish)["error"].is_string());
        assert_eq!(
            inspect(&ctx, "diagnostics.slice(-2).map(d => d.event)"),
            json!(["history.saved", "active.removeFailed.historyPreserved"])
        );
        assert_eq!(event(&ctx, active.clone())["value"][0]["id"], *id);
        let saved = event(&ctx, history.clone());
        assert_eq!(saved["value"][0]["notes"], "a,\"b\"\r\n第二行");
        assert_eq!(saved["value"][0]["end_status"], "已取消");
        ctx.eval::<(), _>("now = '2027-01-01 00:00:00'; failSave = 'toto_end.csv'")
            .unwrap();
        event(&ctx, json!({"type":"clock"}));
        assert_eq!(inspect(&ctx, "documents.has('toto_end_202612.csv')"), true);
        assert_eq!(event(&ctx, history.clone()), saved);
        event(&ctx, json!({"type":"clock"}));
        assert_eq!(
            inspect(&ctx, "documents.get('toto_end_202612.csv').revision"),
            "1"
        );
        let retry = event(
            &ctx,
            json!({"type":"request","method":"finish","data":{
                "id":id,"completed":true,"note":"different"
            }}),
        );
        assert_eq!(retry["value"], "已取消");
        assert_eq!(
            inspect(&ctx, "diagnostics.slice(-2).map(d => d.event)"),
            json!(["history.duplicate", "active.removed"])
        );
        assert_eq!(
            inspect(
                &ctx,
                "diagnostics.every(d => Object.keys(d).every(k => ['op','event','count','durationMs'].includes(k)))"
            ),
            true
        );
        assert_eq!(event(&ctx, active)["value"], json!([]));
        assert_eq!(event(&ctx, history), saved);
        assert_eq!(
            inspect(
                &ctx,
                "documents.get('toto_end.csv').text.split('\\n').length"
            ),
            2
        );
        assert_eq!(inspect(&ctx, "documents.has('state.json')"), false);
    });
}

#[test]
fn csv_is_authoritative_and_invalid_rows_are_never_replaced() {
    with_toto(|ctx| {
        ctx.eval::<(), _>(r#"
            documents.set("state.json", {text:"not used",revision:"1"});
            documents.set("toto_ing.csv", {text:"\uFEFF事项ID,事项内容,计划时间,提醒时间,创建时间,创建序号,提醒状态,响铃时间,备注\nx,\"unclosed",revision:"7"});
        "#).unwrap();
        event(&ctx, json!({"type":"start"}));
        let result = event(&ctx, json!({"type":"request","method":"items"}));
        assert!(result["error"].as_str().unwrap().contains("toto_ing.csv"));
        assert_eq!(inspect(&ctx, "documents.get('toto_ing.csv').revision"), "7");
    });
}

#[test]
fn restart_restores_pending_and_quick_input_uses_local_calendar() {
    with_toto(|ctx| {
        ctx.eval::<(), _>(
            r#"documents.set('state.json', {
            revision: '4',
            text: JSON.stringify({version: 1, items: [{
                id: 'persisted', reminder_at: '2026-12-11 08:00:00', reminder_status: '待确认',
                content: 'persisted', planned_at: null, created_at: '2026-12-10 08:00:00',
                created_order: 1, reminded_at: '2026-12-11 08:00:00', notes: ''
            }], history: {}, lastOrder: 1, scheduledPopups: {}})
        })"#,
        )
        .unwrap();
        event(&ctx, json!({ "type": "start" }));
        assert_eq!(inspect(&ctx, "openings[0].key"), "persisted");
        for (input, plan) in [
            ("test @ W10930", "2026-12-14 09:30:00"),
            ("test @ +0930", "2026-12-12 09:30:00"),
            ("test @ 150930", "2026-12-15 09:30:00"),
            ("test @ 12250930", "2026-12-25 09:30:00"),
            ("test @ 202802290930", "2028-02-29 09:30:00"),
            ("test @ H1M10", "2026-12-11 10:09:00"),
        ] {
            let preview = event(
                &ctx,
                json!({ "type": "request", "method": "preview", "data": { "input": input } }),
            );
            assert_eq!(preview["value"]["plannedAt"], plan, "{input}: {preview}");
        }
        assert!(
            event(
                &ctx,
                json!({ "type": "request", "method": "preview",
            "data": { "input": "test @ 202702290930" } })
            )["error"]
                .is_string()
        );
    });
}

#[test]
fn quickjs_interrupts_a_runaway_handler_and_remains_usable() {
    let runtime = Runtime::new().unwrap();
    let deadline = Instant::now() + Duration::from_millis(25);
    runtime.set_interrupt_handler(Some(Box::new(move || Instant::now() >= deadline)));
    let context = Context::full(&runtime).unwrap();
    context.with(|ctx| assert!(ctx.eval::<(), _>("while(true) {}").is_err()));
    runtime.set_interrupt_handler(None);
    context.with(|ctx| assert_eq!(ctx.eval::<i32, _>("6 * 7").unwrap(), 42));
}

#[test]
fn awaits_native_results_and_recovers_after_a_stalled_promise() {
    use std::{cell::RefCell, sync::atomic::AtomicBool};
    let runtime = Runtime::new().unwrap();
    let context = Context::full(&runtime).unwrap();
    let live = AtomicBool::new(true);
    let deadline = RefCell::new(Instant::now() + Duration::from_secs(2));
    context.with(|ctx| {
        ctx.eval::<(), _>(
            r#"
            let complete;
            function jujuDispatch(message) {
                if (JSON.parse(message).type === "sync") return '{"value":42}';
                return new Promise(resolve => { complete = resolve; });
            }
            function jujuCompleteIo(id, result) { complete(result); }
        "#,
        )
        .unwrap();
        let mut io = super::IoJobs::default();
        io.start(async { Ok(json!(["native", 42])) }, || {})
            .unwrap();
        let expires = Instant::now() + Duration::from_secs(2);
        let result = super::dispatch_event(
            &ctx,
            json!({"type": "async"}),
            |wait| io.result(wait),
            &live,
            &deadline,
            expires,
            false,
        )
        .unwrap()
        .unwrap();
        assert_eq!(result, json!(["native", 42]));
        assert!(
            super::dispatch_event(
                &ctx,
                json!({"type": "async"}),
                |wait| io.result(wait),
                &live,
                &deadline,
                Instant::now(),
                false,
            )
            .is_err()
        );
        assert_eq!(
            super::dispatch_event(
                &ctx,
                json!({"type": "sync"}),
                |wait| io.result(wait),
                &live,
                &deadline,
                expires,
                false,
            )
            .unwrap()
            .unwrap(),
            42
        );
    });
}
#[test]
fn in_flight_write_must_finish_before_session_can_be_reused() {
    let writes = std::sync::Arc::new(super::InFlightWrites::default());
    let lease = writes.lease().unwrap();
    assert!(writes.wait(std::time::Duration::ZERO).is_err());
    drop(lease);
    assert!(writes.wait(std::time::Duration::ZERO).is_ok());
}

#[test]
fn a_late_completion_cannot_displace_a_new_io_result() {
    let mut io = super::IoJobs::default();
    let (release, wait) = tokio::sync::oneshot::channel::<()>();
    io.start(
        async move {
            let _ = wait.await;
            Ok(json!("retired"))
        },
        || {},
    )
    .unwrap();
    io.cancel();
    let current = io.start(async { Ok(json!("current")) }, || {}).unwrap();
    let _ = release.send(());
    let result = io.result(Duration::from_secs(2)).unwrap();
    assert_eq!(result.id, current.as_str().unwrap());
    assert_eq!(result.value.unwrap(), "current");
    assert!(io.result(Duration::ZERO).is_none());
}

#[test]
fn background_reads_unified_settings_without_reading_legacy_documents() {
    with_toto(|ctx| {
        ctx.eval::<(), _>(
            "prefs({daily_review_start_time:'09:00'}); documents.set('settings.json', { text: 'not a configuration document' });",
        ).unwrap();
        assert_eq!(
            event(&ctx, json!({ "type": "start" })),
            json!({ "value": null })
        );
        assert_eq!(inspect(&ctx, "tasks.get('sync')"), json!(1796979600000_i64));
    });
}
