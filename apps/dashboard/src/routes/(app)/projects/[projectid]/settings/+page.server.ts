import { error } from '@sveltejs/kit';
import { getProject } from '#lib/remote/projects.remote.js';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, parent }) => {
	const { project: projectSummary } = await parent();

	const project = await getProject({ projectId: params.projectid });
	if (!project) {
		error(404, 'Project not found');
	}

	return { project, viewerRole: projectSummary.role };
};
