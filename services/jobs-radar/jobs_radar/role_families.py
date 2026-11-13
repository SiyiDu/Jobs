"""The kinds of work a role can be, for browsing and ranking, never removal or
eligibility. Titles are judged into these by `title_families.py`; a posting's
stated primary work and a deep review's duties use the same families."""

DESCRIPTIONS = {
    'software': 'Building software: backend, frontend, full-stack, mobile, web, platform, infrastructure, distributed '
                'systems or developer tools, including products that use AI. Software engineers and developers at '
                'trading or quantitative firms, such as quantitative developers and trading-systems engineers, '
                'belong here.',
    'ai_ml': 'Machine learning or AI as the main work: training, evaluating or researching models, as machine learning '
             'engineers, AI or ML engineers and research scientists do.',
    'quant': 'Quantitative research or trading: quantitative researchers, quantitative analysts, traders and other '
             'trading roles.',
    'data_engineering': 'Building data pipelines, data warehouses and data platforms, as data engineers do.',
    'qa_ops_support': 'Testing, quality assurance, operations or support: test engineers, QA, site reliability, DevOps, '
                      'IT, help desk, technical or developer support, and field service.',
    'hardware': 'Hardware, firmware or embedded systems: electrical and electronics engineering, FPGA, ASIC, RTL, chip '
                'design and embedded software.',
    'unknown': 'Every other kind of work, such as sales, marketing, business, product management, design, data analysis '
               'and data science; and titles that leave the work open, such as a general engineering or AI internship.',
}
FAMILIES = set(DESCRIPTIONS)
