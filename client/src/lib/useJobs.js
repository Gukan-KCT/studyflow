import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.js';

/**
 * Hook to track all active generation jobs across the entire app.
 * Automatically polls while jobs are in flight and slows down when idle.
 */
export function useActiveJobs() {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: ['active-jobs'],
    queryFn: () => api.get('/jobs?active=true'),
    refetchInterval: (q) => {
      const activeCount = q.state.data?.jobs?.length ?? 0;
      return activeCount > 0 ? 2000 : 8000;
    },
  });

  const cancelMutation = useMutation({
    mutationFn: (jobId) => api.post(`/jobs/${jobId}/cancel`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['active-jobs'] });
      queryClient.invalidateQueries({ queryKey: ['document-jobs'] });
    },
  });

  return {
    jobs: query.data?.jobs ?? [],
    isLoading: query.isLoading,
    cancelJob: cancelMutation.mutate,
    isCancelling: cancelMutation.isPending,
  };
}

/**
 * Hook to track generation jobs for a specific document.
 */
export function useDocumentJobs(documentId) {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: ['document-jobs', documentId],
    queryFn: () => api.get(`/jobs?documentId=${documentId}&limit=10`),
    enabled: Boolean(documentId),
    refetchInterval: (q) => {
      const hasActive = q.state.data?.jobs?.some(
        (j) => j.status === 'QUEUED' || j.status === 'RUNNING'
      );
      return hasActive ? 1500 : false;
    },
  });

  const cancelMutation = useMutation({
    mutationFn: (jobId) => api.post(`/jobs/${jobId}/cancel`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['active-jobs'] });
      queryClient.invalidateQueries({ queryKey: ['document-jobs', documentId] });
    },
  });

  const jobs = query.data?.jobs ?? [];
  const activeJobs = jobs.filter((j) => j.status === 'QUEUED' || j.status === 'RUNNING');

  const getActiveJob = (type) =>
    activeJobs.find((j) => j.type === type) || null;

  const getRecentJob = (type) =>
    jobs.find((j) => j.type === type) || null;

  return {
    jobs,
    activeJobs,
    getActiveJob,
    getRecentJob,
    isLoading: query.isLoading,
    cancelJob: cancelMutation.mutate,
    isCancelling: cancelMutation.isPending,
    refetch: query.refetch,
  };
}
//
