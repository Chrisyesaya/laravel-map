<?php
namespace App\Http\Resources;

use Illuminate\Http\Resources\Json\JsonResource;

class VisitResource extends JsonResource
{
    public function toArray($request): array
    {
        return [
            'date' => $this->starts_at->toDateString(),
            'treatments' => $this->treatments->map(fn ($t) => ['what' => $t->description, 'medicine' => $t->medicine?->name, 'subtotal' => $t->subtotal]),
        ];
    }
}
