package dev.agentpe

import java.nio.file.Path

/** Settings from environment variables. The defaults suit a local sandbox only. */
data class Config(
    val host: String,
    val port: Int,
    val databaseUrl: String,
    val databaseUser: String,
    val databasePassword: String,
    val rulesDir: Path,
    val adminToken: String,
    val demoAgentToken: String,
    val grocerApiKey: String,
    val grocerWebhookSecret: String,
    val grocerWebhookUrl: String?,
    val rateLimit: RequestLimit? = null,
) {
    companion object {
        fun fromEnv(env: Map<String, String> = System.getenv()) = Config(
            host = env["HOST"] ?: "0.0.0.0",
            port = env["PORT"]?.toInt() ?: 8080,
            databaseUrl = env["DATABASE_URL"] ?: "jdbc:postgresql://localhost:5432/agentpe",
            databaseUser = env["DATABASE_USER"] ?: "agentpe",
            databasePassword = env["DATABASE_PASSWORD"] ?: "agentpe",
            rulesDir = Path.of(env["RULES_DIR"] ?: "../rules"),
            adminToken = env["SIM_ADMIN_TOKEN"] ?: DEV_ADMIN_TOKEN,
            demoAgentToken = env["DEMO_AGENT_TOKEN"] ?: "agent_sandbox_aditya",
            grocerApiKey = env["DEMO_GROCER_API_KEY"] ?: "mk_sandbox_demo_grocer",
            grocerWebhookSecret = env["DEMO_GROCER_WEBHOOK_SECRET"] ?: "whsec_sandbox_demo_grocer",
            grocerWebhookUrl = env["DEMO_GROCER_WEBHOOK_URL"],
            rateLimit = RequestLimit.fromEnv(env),
        )

        const val DEV_ADMIN_TOKEN = "sandbox-admin"
    }
}

/**
 * How many requests one visitor of a public sandbox may send. [header] is where the host's proxy puts the visitor's
 * address. Requests without it come over the private network, from parts of AgentPe that have limits of their own.
 */
data class RequestLimit(val perMinute: Int, val header: String) {
    companion object {
        fun fromEnv(env: Map<String, String>): RequestLimit? {
            val perMinute = env["RATE_LIMIT_PER_MINUTE"]
            val header = env["CLIENT_IP_HEADER"]
            require((perMinute == null) == (header == null)) { "Set both RATE_LIMIT_PER_MINUTE and CLIENT_IP_HEADER, or neither." }
            return perMinute?.let { RequestLimit(it.toInt(), header!!) }
        }
    }
}
