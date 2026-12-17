import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import ModelPapersTab from './components/ModelPapersTab.jsx';
import ModelPaperViewer from './components/ModelPaperViewer.jsx';

function renderWithProviders(ui, queryData = {}) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });
  for (const [key, data] of Object.entries(queryData)) {
    queryClient.setQueryData(JSON.parse(key), data);
  }
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/']}>
        {ui}
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('Model Question Papers Frontend UI', () => {
  it('renders all three core panels in ModelPapersTab', () => {
    const document = { id: 'doc-123', title: 'Data Structures' };
    const html = renderWithProviders(<ModelPapersTab document={document} />, {
      '[ "sample-papers", "doc-123" ]': {
        samplePapers: [
          {
            id: 'sp-1',
            originalFilename: 'past_exam_2025.pdf',
            sizeBytes: 10240,
            status: 'READY',
            createdAt: '2026-10-30T12:00:00Z',
          },
        ],
      },
      '[ "blueprints", "doc-123" ]': {
        blueprints: [
          {
            id: 'bp-1',
            title: 'B.E. DEGREE EXAMINATIONS',
            durationMinutes: 180,
            totalMarks: 100,
            isApproved: true,
            sections: [
              {
                name: 'PART A',
                questionType: 'SHORT_ANSWER',
                totalQuestions: 10,
                questionsToAttempt: 10,
                marksPerQuestion: 2,
                choiceRule: 'ALL_COMPULSORY',
                totalMarks: 20,
              },
            ],
          },
        ],
      },
      '[ "model-papers", "doc-123" ]': {
        modelPapers: [
          {
            id: 'mp-1',
            title: 'Model Question Paper 1 - Semester End',
            durationMinutes: 180,
            totalMarks: 100,
            sections: [{ id: 's1', questions: [{}, {}] }],
            createdAt: '2026-10-30T14:00:00Z',
          },
        ],
      },
      '[ "document-jobs", "doc-123" ]': { jobs: [] },
    });

    // Verify 3 core sections exist
    expect(html).toContain('Reference Sample Question Papers');
    expect(html).toContain('Examination Blueprint &amp; Mathematical Marks Distribution');
    expect(html).toContain('Generated Model Question Papers');

    // Verify sample paper listed
    expect(html).toContain('past_exam_2025.pdf');

    // Verify blueprint details
    expect(html).toContain('B.E. DEGREE EXAMINATIONS');
    expect(html).toContain('180 Minutes');
    expect(html).toContain('100 Marks');

    // Verify model paper listed
    expect(html).toContain('Model Question Paper 1 - Semester End');
    expect(html).toContain('View Paper');
  });

  it('renders formal academic layout and questions in ModelPaperViewer', () => {
    const mockPaper = {
      id: 'mp-test',
      title: 'MODEL QUESTION PAPER - DATA STRUCTURES',
      durationMinutes: 180,
      totalMarks: 100,
      instructions: [
        'Answer all questions from Part A',
        'Answer either (a) or (b) from each question in Part B',
      ],
      sections: [
        {
          id: 'sec-a',
          name: 'PART A',
          choiceRule: 'ALL_COMPULSORY',
          totalQuestions: 10,
          questionsToAttempt: 10,
          marksPerQuestion: 2,
          totalMarks: 20,
          questions: [
            {
              id: 'q1',
              questionNumber: '1',
              text: 'Define stack and state the LIFO principle.',
              marks: 2,
              bloomLevel: 'REMEMBER',
              topic: 'Linear Structures',
              answerKey: 'A stack is a linear data structure following Last In First Out.',
              markingScheme: '1 mark definition, 1 mark LIFO principle.',
            },
          ],
        },
        {
          id: 'sec-b',
          name: 'PART B',
          choiceRule: 'INTERNAL_CHOICE',
          totalQuestions: 2,
          questionsToAttempt: 1,
          marksPerQuestion: 16,
          totalMarks: 16,
          questions: [
            {
              id: 'q11a',
              questionNumber: '11(a)',
              text: 'Explain AVL tree balance factor and rotations.',
              marks: 16,
              choiceType: 'OR',
              orGroup: 'Q11',
              answerKey: 'AVL balance factor is in {-1, 0, 1}.',
            },
            {
              id: 'q11b',
              questionNumber: '11(b)',
              text: 'Describe binary search tree insertion and deletion algorithms.',
              marks: 16,
              choiceType: 'OR',
              orGroup: 'Q11',
              answerKey: 'BST maintains left < root < right.',
            },
          ],
        },
      ],
    };

    const html = renderToStaticMarkup(
      <ModelPaperViewer paper={mockPaper} onBack={() => {}} subjectName="Data Structures" />
    );

    // Header checks
    expect(html).toContain('MODEL QUESTION PAPER - DATA STRUCTURES');
    expect(html).toContain('Duration:</span> 180 Minutes');
    expect(html).toContain('Maximum Marks:</span> 100 Marks');
    expect(html).toContain('Subject: Data Structures');
    expect(html).toContain('Reg. No:');

    // Section and choice checks
    expect(html).toContain('PART A');
    expect(html).toContain('Define stack and state the LIFO principle.');
    expect(html).toContain('[2 Marks]');
    expect(html).toContain('(OR)');
    expect(html).toContain('PART B');
    expect(html).toContain('Explain AVL tree balance factor and rotations.');
    expect(html).toContain('Describe binary search tree insertion and deletion algorithms.');

    // Action buttons
    expect(html).toContain('Print / PDF');
    expect(html).toContain('Export MD');
    expect(html).toContain('Practice Exam Mode');
    expect(html).toContain('Show Marking Scheme');
  });
});

//
