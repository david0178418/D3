import { Denied } from "./bindings"
import { originalDefinition, replay, structureChanged } from "./delivery"
import { currentField } from "./layout-data"
import { RecordConflict, writeFingerprint, writeSource } from "./records"
import type { Values } from "./applications"
import type { Delivery } from "./resource-protocol"
import type { DataResource, Resource } from "./shared"

// Credentials, grants and the target binding have already been rechecked.
// Check the original intent before translating so an acknowledged insert
// never asks for a new destination if another list has since been added.
export const deliverRecord = function (
	source: DataResource | Resource, intent: Delivery, now: number, scope: string,
) {
	const previous = source.receipts?.find((r) => r.operation === intent.operation)
	if (previous) {
		const { mutation, bases, definition, destination } = intent
		if (previous.digest !== writeFingerprint(scope, mutation, bases, definition, destination))
			throw new Denied("This operation ID already confirmed a different change.")
		return previous.row
	}
	const { mutation, bases } = replay(source, intent)
	try {
		return writeSource(source, intent.operation, mutation, now, scope, bases, "resource", intent)
	} catch (error) {
		if (!(error instanceof RecordConflict) || !error.latest || source.kind !== "data" ||
			intent.mutation.op !== "update" || !structureChanged(source, intent.definition)) throw error
		// A replica still displays the original layout until its queue drains.
		// Return conflict keys in that vocabulary so a reviewed choice advances
		// only the contested bases in the original intent.
		const previous = originalDefinition(source, intent.definition)
		const fields: string[] = []
		const values: Values = {}
		for (const key of Object.keys(intent.mutation.values)) {
			const field = currentField(source, previous, mutation.name, key)
			if (!field || !error.fields.includes(field.name)) continue
			fields.push(key)
			const value = error.latest.values[field.name]
			if (value !== undefined) values[key] = value
		}
		throw new RecordConflict(error.message, { ...error.latest, values }, fields)
	}
}
