import type { ExtensionPack } from '../types.ts';
import { neowikiListSchemas } from './neowiki-list-schemas.ts';
import { neowikiGetSchema } from './neowiki-get-schema.ts';
import { neowikiCreateSchema } from './neowiki-create-schema.ts';
import { neowikiUpdateSchema } from './neowiki-update-schema.ts';
import { neowikiDeleteSchema } from './neowiki-delete-schema.ts';
import { neowikiCypherQuery } from './neowiki-cypher-query.ts';
import { neowikiSparqlQuery } from './neowiki-sparql-query.ts';
import { neowikiSearchSubjects } from './neowiki-search-subjects.ts';
import { neowikiListSubjects } from './neowiki-list-subjects.ts';
import { neowikiGetSubject } from './neowiki-get-subject.ts';
import { neowikiGetReferencingSubjects } from './neowiki-get-referencing-subjects.ts';
import { neowikiGetPageSubjects } from './neowiki-get-page-subjects.ts';
import { neowikiCreateSubject } from './neowiki-create-subject.ts';
import { neowikiUpdateSubject } from './neowiki-update-subject.ts';
import { neowikiSetStatement } from './neowiki-set-statement.ts';
import { neowikiRemoveStatement } from './neowiki-remove-statement.ts';
import { neowikiDeleteSubject } from './neowiki-delete-subject.ts';
import { neowikiSetMainSubject } from './neowiki-set-main-subject.ts';
import { neowikiMoveSubject } from './neowiki-move-subject.ts';
import { neowikiValidateSubject } from './neowiki-validate-subject.ts';
import { neowikiMintSubjectIds } from './neowiki-mint-subject-ids.ts';

export const neowikiPack: ExtensionPack = {
	id: 'neowiki',
	extensionNames: ['NeoWiki'],
	instructions:
		'On a wiki with NeoWiki, a page can hold NeoWiki Subjects, whose Statements the page shows apart from its wikitext, such as in an infobox. A Statement and the wikitext can state the same fact, and get-page and update-page cover only the wikitext. To change a fact on such a page, read its Subjects with `neowiki-get-page-subjects`, and where a Statement states the fact, change it with `neowiki-set-statement` as well as any wikitext that states it.',
	tools: [
		neowikiListSchemas,
		neowikiGetSchema,
		neowikiCreateSchema,
		neowikiUpdateSchema,
		neowikiDeleteSchema,
		neowikiCypherQuery,
		neowikiSparqlQuery,
		neowikiSearchSubjects,
		neowikiListSubjects,
		neowikiGetSubject,
		neowikiGetReferencingSubjects,
		neowikiGetPageSubjects,
		neowikiCreateSubject,
		neowikiUpdateSubject,
		neowikiSetStatement,
		neowikiRemoveStatement,
		neowikiDeleteSubject,
		neowikiSetMainSubject,
		neowikiMoveSubject,
		neowikiValidateSubject,
		neowikiMintSubjectIds,
	],
};
