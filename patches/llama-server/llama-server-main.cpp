#include "arg.h"
#include "common.h"
#include "log.h"
#include "server-context.h"
#include "server-http.h"

#include <atomic>
#include <csignal>
#include <functional>
#include <memory>
#include <thread>

static std::function<void(int)> g_shutdown_handler;
static std::atomic_flag g_is_terminating = ATOMIC_FLAG_INIT;

static void signal_handler(int signal) {
    if (g_is_terminating.test_and_set()) {
        fprintf(stderr, "Received second interrupt, terminating immediately.\n");
        std::exit(1);
    }
    if (g_shutdown_handler) {
        g_shutdown_handler(signal);
    }
}

int main(int argc, char ** argv) {
    common_params params;

    if (!common_params_parse(argc, argv, params, LLAMA_EXAMPLE_SERVER)) {
        return 1;
    }

    if (params.n_parallel < 0) {
        params.n_parallel = 1;
    }

    common_init();

    server_context ctx_server;
    llama_backend_init();
    llama_numa_init(params.numa);

    server_http_context ctx_http;
    if (!ctx_http.init(params)) {
        LOG_ERR("failed to initialize HTTP server\n");
        return 1;
    }

    server_routes routes(params, ctx_server);
    routes.init_routes();

    // Register OpenAI-compatible and management routes
    ctx_http.get ("/health",                 routes.get_health);
    ctx_http.get ("/v1/health",              routes.get_health);
    ctx_http.get ("/metrics",                routes.get_metrics);
    ctx_http.get ("/slots",                  routes.get_slots);
    ctx_http.get ("/props",                  routes.get_props);
    ctx_http.get ("/models",                 routes.get_models);
    ctx_http.get ("/v1/models",              routes.get_models);
    ctx_http.post("/completion",             routes.post_completions);
    ctx_http.post("/completions",            routes.post_completions);
    ctx_http.post("/v1/completions",         routes.post_completions_oai);
    ctx_http.post("/chat/completions",       routes.post_chat_completions);
    ctx_http.post("/v1/chat/completions",    routes.post_chat_completions);
    ctx_http.post("/v1/responses",           routes.post_responses_oai);
    ctx_http.post("/v1/embeddings",          routes.post_embeddings_oai);
    ctx_http.post("/embedding",              routes.post_embeddings);
    ctx_http.post("/embeddings",             routes.post_embeddings);
    ctx_http.post("/tokenize",               routes.post_tokenize);
    ctx_http.post("/detokenize",             routes.post_detokenize);
    ctx_http.post("/apply-template",         routes.post_apply_template);

    g_shutdown_handler = [&](int) {
        ctx_server.terminate();
    };

#if defined(_WIN32)
    std::signal(SIGINT,  signal_handler);
    std::signal(SIGTERM, signal_handler);
#else
    struct sigaction sigint_action {};
    sigint_action.sa_handler = signal_handler;
    sigemptyset(&sigint_action.sa_mask);
    sigint_action.sa_flags = 0;
    sigaction(SIGINT,  &sigint_action, nullptr);
    sigaction(SIGTERM, &sigint_action, nullptr);
#endif

    if (!ctx_http.start()) {
        LOG_ERR("failed to start HTTP server\n");
        return 1;
    }

    LOG_INF("loading model: %s\n", params.model.path.c_str());
    if (!ctx_server.load_model(params)) {
        ctx_http.stop();
        LOG_ERR("failed to load model\n");
        return 1;
    }

    routes.update_meta(ctx_server);
    ctx_http.is_ready.store(true);

    LOG_INF("llama-server is listening on %s\n", ctx_http.listening_address.c_str());

    ctx_server.start_loop();

    ctx_http.stop();
    llama_backend_free();
    return 0;
}
