package dev.agentpe

import kotlinx.serialization.Serializable

/** Why something was refused. `ruleViolation` is the rulebook ID when a rule was the reason. */
@Serializable
data class Failure(val code: String, val message: String, val ruleViolation: String? = null)

fun ruleFailure(rule: String, message: String) = Failure("rule_violation", message, rule)

@Serializable
data class ErrorBody(val error: Failure)

class ApiException(
    val status: Int,
    val failure: Failure,
    /** Runs after the failed operation is rolled back, in the same database transaction. */
    val afterRollback: (() -> Unit)? = null,
) : RuntimeException(failure.message)

fun badRequest(message: String, code: String = "invalid_request"): Nothing = throw ApiException(400, Failure(code, message))
fun notFound(what: String): Nothing = throw ApiException(404, Failure("not_found", "No such $what."))
fun forbidden(message: String): Nothing = throw ApiException(403, Failure("forbidden", message))
fun conflict(code: String, message: String): Nothing = throw ApiException(409, Failure(code, message))
fun ruleViolation(rule: String, message: String): Nothing = throw ApiException(422, ruleFailure(rule, message))

/** Rupees for people, in Indian digit grouping: 1234567 paise is ₹12,345.67. */
fun rupees(paise: Long): String {
    val whole = (paise / 100).toString()
    val grouped = if (whole.length <= 3) {
        whole
    } else {
        whole.dropLast(3).reversed().chunked(2).joinToString(",").reversed() + "," + whole.takeLast(3)
    }
    return if (paise % 100 == 0L) "₹$grouped" else "₹$grouped.%02d".format(paise % 100)
}
