package dev.agentpe

import com.networknt.schema.InputFormat
import com.networknt.schema.SchemaRegistry
import com.networknt.schema.SpecificationVersion
import kotlinx.serialization.Serializable
import tools.jackson.databind.JsonNode
import tools.jackson.dataformat.yaml.YAMLMapper
import java.nio.file.Path
import kotlin.io.path.exists
import kotlin.io.path.extension
import kotlin.io.path.listDirectoryEntries
import kotlin.io.path.name
import kotlin.io.path.readText

class RulebookException(message: String) : RuntimeException(message)

@Serializable
data class RuleValue(val amount: Long? = null, val flag: Boolean? = null, val unit: String)

@Serializable
data class PrimaryRef(val document: String, val clause: String, val url: String? = null)

@Serializable
data class Rule(
    val id: String,
    val block: String,
    val description: String,
    val value: RuleValue,
    val scope: List<String>,
    val sourceUrl: String,
    val sourceTitle: String,
    val quote: String,
    val retrieved: String,
    val confidence: String,
    val primaryRef: PrimaryRef? = null,
    val openQuestion: String? = null,
    val experimental: Boolean = false,
)

/** Every limit the switch applies, read from `rules/`. Nothing in the switch hard-codes a limit. */
class Rulebook(val rules: Map<String, Rule>) {
    fun rule(id: String): Rule = rules[id] ?: throw RulebookException("No rule $id in the rulebook")

    private fun amount(id: String, unit: String): Long {
        val value = rule(id).value
        if (value.unit != unit || value.amount == null) throw RulebookException("$id is not in $unit")
        return value.amount
    }

    fun paise(id: String): Long = amount(id, "paise")
    fun count(id: String): Long = amount(id, "count")
    fun hours(id: String): Long = amount(id, "hours")
    fun days(id: String): Long = amount(id, "days")
    fun months(id: String): Long = amount(id, "months")
    fun flag(id: String): Boolean = rule(id).value.flag ?: throw RulebookException("$id is not on/off")

    companion object {
        /** Reads and checks every file. Throws on the first problem so a bad rulebook stops start-up. */
        fun load(dir: Path): Rulebook {
            val schemaFile = dir.resolve("schema/rulebook.schema.json")
            if (!schemaFile.exists()) throw RulebookException("No rulebook schema at $schemaFile")
            val schema = SchemaRegistry.withDefaultDialect(SpecificationVersion.DRAFT_2020_12)
                .getSchema(schemaFile.readText(), InputFormat.JSON)
            val yaml = YAMLMapper()
            val rules = linkedMapOf<String, Rule>()
            val folders = listOf(dir, dir.resolve("experimental")).filter { it.exists() }
            val files = folders.flatMap { it.listDirectoryEntries() }.filter { it.extension == "yaml" }.sortedBy { it.name }
            if (files.isEmpty()) throw RulebookException("No rulebook files in $dir")
            for (file in files) {
                val text = file.readText()
                val errors = schema.validate(text, InputFormat.YAML)
                if (errors.isNotEmpty()) throw RulebookException("$file is not valid: " + errors.joinToString("; ") { "${it.instanceLocation} ${it.message}" })
                val root = yaml.readTree(text)
                for (node in root["rules"]) {
                    val rule = node.toRule(root["block"].asString(), root["experimental"].asBoolean())
                    if (rules.put(rule.id, rule) != null) throw RulebookException("$file defines ${rule.id} again")
                }
            }
            return Rulebook(rules)
        }

        private fun JsonNode.toRule(block: String, experimental: Boolean) = Rule(
            id = this["id"].asString(),
            block = block,
            description = this["description"].asString(),
            value = RuleValue(this["value"]["amount"]?.asLong(), this["value"]["flag"]?.asBoolean(), this["value"]["unit"].asString()),
            scope = this["scope"].toList().map { it.asString() },
            sourceUrl = this["source_url"].asString(),
            sourceTitle = this["source_title"].asString(),
            quote = this["quote"].asString(),
            retrieved = this["retrieved"].asString(),
            confidence = this["confidence"].asString(),
            primaryRef = this["primary_ref"]?.let { PrimaryRef(it["document"].asString(), it["clause"].asString(), it["url"]?.asString()) },
            openQuestion = this["open_question"]?.asString(),
            experimental = experimental,
        )
    }
}
